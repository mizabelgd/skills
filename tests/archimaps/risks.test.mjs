// Risks: file-level findings (detectors/hygiene), graph findings (risks.mjs), analyst risks, accept and check --fail-on.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tempProject, cli, cliJson, readJson, LIB, CLI } from './helpers.mjs';

const { scan } = await import(path.join(LIB, 'scanner.mjs'));
const { analyze } = await import(path.join(LIB, 'analyzer.mjs'));
const { validateModel } = await import(path.join(LIB, 'validate.mjs'));
const { mergeModel } = await import(path.join(LIB, 'model-ops.mjs'));
const { deriveRisks, finishRisks } = await import(path.join(LIB, 'risks.mjs'));

// Fake credentials, built at run time so this file holds no credential-shaped literal.
const AWS_KEY = 'AKIA' + 'Z'.repeat(16);
const DB_PASS = 'hunter2-' + 'local';

const FILES = {
  'api/package.json': JSON.stringify({ name: 'api', dependencies: { express: '4', pg: '8' } }, null, 2),
  'api/src/index.js': "import express from 'express';\nimport pg from 'pg';\nconst app = express();\nconst pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });\napp.get('/x', (q, r) => r.send('x'));\napp.listen(3000);\n",
  'api/src/aws.js': `export const client = { accessKeyId: '${AWS_KEY}' };\nconst password = process.env.DB_PASSWORD;\nconst passwordField = 'password';\n`,
  'api/Dockerfile': 'FROM node\nWORKDIR /app\nCOPY . .\nCMD ["node", "src/index.js"]\n',
  'worker/package.json': JSON.stringify({ name: 'worker', dependencies: { express: '4' } }, null, 2),
  'worker/src/index.js': "import express from 'express';\nexpress().listen(4000);\n",
  'worker/Dockerfile': 'FROM node:20 AS build\nRUN echo build\nFROM node:20-slim\nUSER node\nCMD ["node"]\n',
  'docker-compose.yml': [
    'services:',
    '  api:',
    '    build: ./api',
    '    environment:',
    `      DATABASE_URL: postgres://app:${DB_PASS}@db:5432/app`,
    '      STRIPE_API_KEY: ${STRIPE_API_KEY}',
    '      TOKEN_TTL: 3600',
    '  worker:',
    '    build: ./worker',
    '    privileged: true',
    '    volumes:',
    '      - /var/run/docker.sock:/var/run/docker.sock',
    '  db:',
    '    image: postgres:16',
    '    ports:',
    '      - "5432:5432"',
    '    environment:',
    `      POSTGRES_PASSWORD: ${DB_PASS}`,
    '  cache:',
    '    image: redis',
    '    ports:',
    '      - "127.0.0.1:6379:6379"',
    '',
  ].join('\n'),
  'k8s/app.yaml': 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: app\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n          image: shop/app:1.2.0\n          securityContext:\n            privileged: true\n        - name: sidecar\n          image: shop/sidecar:1.0\n          resources:\n            limits:\n              memory: 128Mi\n',
  'infra/main.tf': 'resource "aws_db_instance" "db" {\n  username = "app"\n  password = var.db_password\n}\n',
  '.env.example': 'API_KEY=changeme\nSECRET_TOKEN=<your token>\n',
};

function build(files = FILES) {
  const dir = tempProject(files);
  cli(dir, 'run', '--no-open');
  return { dir, model: readJson(path.join(dir, '.archimaps/model.json')) };
}
const rulesAt = (model, rule) => model.risks.filter((r) => r.rule === rule);

test('hygiene: credentials, privileged containers, published stores, root images, unpinned images, limits', () => {
  const { dir, model } = build();
  const at = (rule) => rulesAt(model, rule).map((r) => `${r.evidence[0].file}:${r.evidence[0].line}`).sort();

  assert.deepEqual(at('SEC-SECRET-TOKEN'), ['api/src/aws.js:1']);
  assert.equal(rulesAt(model, 'SEC-SECRET-TOKEN')[0].severity, 'critical');
  assert.deepEqual(at('SEC-SECRET-LITERAL'), ['docker-compose.yml:18', 'docker-compose.yml:5']);
  assert.deepEqual(at('SEC-PRIVILEGED-CONTAINER'), ['docker-compose.yml:10', 'docker-compose.yml:12', 'k8s/app.yaml:12']);
  assert.deepEqual(at('SEC-DATASTORE-PUBLISHED'), ['docker-compose.yml:16'], 'the cache bound to 127.0.0.1 is fine');
  assert.deepEqual(at('SEC-CONTAINER-ROOT'), ['api/Dockerfile:1'], 'worker switches to USER node');
  assert.deepEqual(at('OPS-IMAGE-UNPINNED'), ['api/Dockerfile:1', 'docker-compose.yml:20']);
  assert.deepEqual(at('OPS-NO-RESOURCE-LIMITS'), ['k8s/app.yaml:10'], 'the sidecar has limits');

  // attributed to what the file defines
  const literal = rulesAt(model, 'SEC-SECRET-LITERAL').find((r) => r.evidence[0].line === 5);
  assert.ok(literal.components.includes(`app:${model.project.roots[0].id}/api`), JSON.stringify(literal.components));
  assert.ok(rulesAt(model, 'SEC-CONTAINER-ROOT')[0].components[0].endsWith('/api'));

  // no secret value reaches anything Archimaps writes
  for (const f of ['model.json', 'architecture.md', 'index.html']) {
    const text = fs.readFileSync(path.join(dir, '.archimaps', f), 'utf8');
    assert.ok(!text.includes(DB_PASS), `${f} leaks the password`);
    assert.ok(!text.includes(AWS_KEY), `${f} leaks the key`);
  }
});

test('hygiene: placeholders, environment reads and non-secret keys are not risks', () => {
  const { model } = build();
  const files = new Set(model.risks.filter((r) => r.rule.startsWith('SEC-SECRET')).map((r) => r.evidence[0].file));
  assert.ok(!files.has('infra/main.tf'), 'var.db_password is a reference');
  assert.ok(!files.has('.env.example'), 'changeme and <your token> are placeholders');
  assert.ok(!model.risks.some((r) => r.rule.startsWith('SEC-SECRET') && r.evidence[0].file === 'api/src/aws.js' && r.evidence[0].line > 1));
  assert.ok(!model.risks.some((r) => r.evidence[0].file === 'docker-compose.yml' && [6, 7].includes(r.evidence[0].line)), '${STRIPE_API_KEY} and TOKEN_TTL');
});

// ---------------------------------------------------------------- graph rules
const ev = (n) => [{ root: 'r', file: 'src/x.js', line: n, snippet: `line ${n}` }];
const C = (id, kind, extra = {}) => ({ id, name: id.split(':').pop(), kind, confidence: 'confirmed', evidence: [], ...extra });
const R = (kind, from, to, extra = {}) => ({ id: `${kind}:${from}->${to}`, kind, from, to, mode: kind === 'async-message' ? 'async' : 'sync', confidence: 'confirmed', evidence: ev(1), ...extra });

function graph() {
  const components = [
    C('app:web', 'frontend'), C('gateway:gw', 'gateway'), C('app:a', 'service'), C('app:b', 'service'), C('app:c', 'service'), C('app:d', 'service'),
    C('database:db', 'database'), C('cache:redis', 'cache'), C('ext:pay', 'external-api', { properties: { hosts: ['api.pay.com'] } }),
    C('topic:t', 'topic'), C('app:e', 'service'), C('app:f', 'service'), C('unresolved:X_URL', 'unknown'),
    C('mod:a/one', 'module', { parent: 'app:a' }), C('mod:a/two', 'module', { parent: 'app:a' }), C('app:lib1', 'library'), C('app:lib2', 'library'),
  ];
  const relations = [
    R('runtime-call', 'app:web', 'database:db'),
    R('runtime-call', 'app:web', 'gateway:gw'),
    R('runtime-call', 'gateway:gw', 'app:a'),
    R('runtime-call', 'app:a', 'app:b'),
    R('runtime-call', 'app:b', 'app:c'),
    R('runtime-call', 'app:c', 'app:d'),
    R('runtime-call', 'app:a', 'database:db'),
    R('runtime-call', 'app:b', 'database:db'),
    R('runtime-call', 'app:e', 'app:f'),
    R('runtime-call', 'app:f', 'app:e'),
    R('async-message', 'app:c', 'topic:t'),
    R('async-message', 'topic:t', 'app:a'),
    R('runtime-call', 'app:d', 'ext:pay', { evidence: [{ root: 'r', file: 'src/pay.js', line: 3, snippet: "fetch('http://api.pay.com/v1/charge')" }] }),
    R('runtime-call', 'app:e', 'unresolved:X_URL', { confidence: 'unverified', rationale: 'Target is configured at deploy time.' }),
    R('runtime-call', 'app:web', 'cache:redis', { confidence: 'unverified', rationale: 'client only' }),
    R('code-dependency', 'mod:a/one', 'mod:a/two'),
    R('code-dependency', 'mod:a/two', 'mod:a/one'),
    R('code-dependency', 'app:lib1', 'app:lib2'),
  ];
  return { components, relations, risks: [] };
}

test('graph risks: frontend to store, shared store, sync cycle, long chain, code cycle, plain HTTP, unresolved', () => {
  const risks = deriveRisks(graph());
  const by = (rule) => risks.filter((r) => r.rule === rule);
  assert.deepEqual(by('ARCH-FRONTEND-DATASTORE').map((r) => r.components), [['app:web', 'database:db']], 'the unverified link to redis is not used');
  assert.deepEqual(by('ARCH-SHARED-DATASTORE').map((r) => r.components), [['database:db', 'app:a', 'app:b']], 'the frontend is reported on its own, not as an owner');
  assert.deepEqual(by('ARCH-SYNC-CYCLE').map((r) => r.components), [['app:e', 'app:f']], 'the loop through a topic is asynchronous');
  const chain = by('ARCH-LONG-SYNC-CHAIN');
  assert.equal(chain.length, 1);
  assert.deepEqual(chain[0].path, ['app:web', 'gateway:gw', 'app:a', 'app:b', 'app:c', 'app:d']);
  assert.deepEqual(chain[0].relations[0], 'runtime-call:app:web->gateway:gw', 'relations in reading order');
  assert.deepEqual(by('ARCH-CODE-CYCLE').map((r) => r.components), [['mod:a/one', 'mod:a/two']]);
  assert.equal(by('SEC-PLAINTEXT-EXTERNAL').length, 1);
  assert.equal(by('SEC-PLAINTEXT-EXTERNAL')[0].evidence[0].file, 'src/pay.js');
  assert.equal(by('OPS-UNRESOLVED-TARGET').length, 1);
  assert.ok(risks.every((r) => r.evidence.length && r.relations.length && r.why && r.fix));
});

test('graph risks: https, localhost and short chains are not risks', () => {
  const m = graph();
  m.relations = m.relations.filter((r) => !['app:c', 'app:d', 'app:e', 'app:f', 'app:web'].includes(r.from));
  m.relations.push(R('runtime-call', 'app:d', 'ext:pay', { id: 'safe', evidence: [{ root: 'r', file: 'a.js', line: 1, snippet: "fetch('https://api.pay.com') // http://localhost:8080 in dev" }] }));
  const rules = new Set(deriveRisks(m).map((r) => r.rule));
  assert.ok(!rules.has('ARCH-LONG-SYNC-CHAIN') && !rules.has('ARCH-SYNC-CYCLE') && !rules.has('SEC-PLAINTEXT-EXTERNAL'), [...rules].join(', '));
});

// ---------------------------------------------------------------- analyst risks and accept
test('analyst risks: K1/K2 validation, catalog severity, AGENT- prefix, suppression of a scanner risk', () => {
  const dir = tempProject({ 'package.json': JSON.stringify({ name: 'svc', dependencies: { express: '4' } }), 'src/a.js': "import express from 'express';\nconst app = express();\napp.post('/pay', (q, r) => r.send(q.body.amount));\n", Dockerfile: 'FROM node:20\nCMD ["node"]\n' });
  const base = analyze(scan([dir], { baseDir: dir }));
  const root = base.project.roots[0].id;
  const scannerRisk = base.risks.find((r) => r.rule === 'SEC-CONTAINER-ROOT');
  assert.ok(scannerRisk);
  const overlay = {
    risks: [
      { rule: 'trusts client amount', severity: 'high', category: 'security', title: 'Amount comes from the client', components: [`app:${root}/.`, 'app:ghost'], evidence: [{ file: 'src/a.js', line: 3 }] },
      { rule: 'SEC-PLAINTEXT-EXTERNAL', severity: 'low', title: 'x', evidence: [{ file: 'src/a.js', line: 2 }] },
      { title: 'Invented', severity: 'high', evidence: [{ file: 'src/ghost.js', line: 1, snippet: 'nothing' }] },
      { title: 'Bad severity', severity: 'urgent', evidence: [{ file: 'src/a.js', line: 1 }] },
      { title: 'Guess', severity: 'medium', confidence: 'inferred', evidence: [{ file: 'src/a.js', line: 1 }] },
    ],
    suppress: [{ id: scannerRisk.id, reason: 'The image is only used for local tests.' }],
  };
  const v = validateModel(mergeModel(base, overlay), { baseDir: dir });
  const agent = v.risks.find((r) => r.title === 'Amount comes from the client');
  assert.equal(agent.rule, 'AGENT-TRUSTS-CLIENT-AMOUNT');
  assert.equal(agent.origin, 'analyst');
  assert.deepEqual(agent.components, [`app:${root}/.`]);
  assert.ok(v.validation.warnings.some((w) => /app:ghost/.test(w) && /K2/.test(w)));
  assert.equal(v.risks.find((r) => r.rule === 'SEC-PLAINTEXT-EXTERNAL').severity, 'high', 'a catalog rule keeps its severity');
  assert.ok(v.validation.rejected.some((r) => r.type === 'risk' && /K2/.test(r.reason)), 'fabricated evidence');
  assert.ok(v.validation.rejected.some((r) => r.type === 'risk' && /K1/.test(r.reason)), 'unknown severity');
  assert.equal(v.risks.find((r) => r.title === 'Guess').confidence, 'unverified', 'inferred without rationale (C2)');
  assert.ok(!v.risks.some((r) => r.id === scannerRisk.id));
});

test('accept and check --fail-on: CI fails on open risks at or above the level, accepted ones pass', () => {
  const { dir } = build();
  const check = (...a) => spawnSync(process.execPath, [CLI, 'check', '--rules-only', ...a], { cwd: dir, encoding: 'utf8' });
  assert.equal(check().status, 0, 'without --fail-on risks never fail check');
  const crit = check('--fail-on', 'critical');
  assert.equal(crit.status, 1);
  assert.match(crit.stdout, /1 open risk\(s\) at critical or above/);
  assert.equal(check('--fail-on', 'urgent').status, 1);

  fs.writeFileSync(path.join(dir, '.archimaps/config.json'), JSON.stringify({ accept: [
    { rule: 'SEC-SECRET-TOKEN', file: 'api/src/*.js', reason: 'Test key from the provider docs; revoked.' },
    { rule: 'SEC-NOPE', reason: 'matches nothing' },
    { rule: 'OPS-*' },
  ] }));
  assert.equal(check('--fail-on', 'critical').status, 0);
  const res = cliJson(dir, 'build');
  assert.equal(res.risks.critical, 0);
  assert.equal(res.risks.accepted, 1);
  const model = readJson(path.join(dir, '.archimaps/model.json'));
  assert.equal(model.risks.find((r) => r.rule === 'SEC-SECRET-TOKEN').accepted.reason, 'Test key from the provider docs; revoked.');
  assert.ok(model.validation.warnings.some((w) => /SEC-NOPE.*matches no risk/.test(w)));
  assert.ok(model.validation.warnings.some((w) => /accept\[2\].*needs a reason/.test(w)));

  const text = cli(dir, 'query', 'risks', '--min', 'high');
  assert.match(text, /^Risks: 0 critical · \d+ high/m);
  assert.ok(!/SEC-SECRET-TOKEN/.test(text), 'accepted risks are hidden unless --all');
  assert.match(cli(dir, 'query', 'risks', '--all'), /accepted: Test key/);
  assert.match(cli(dir, 'query', 'risks', 'worker'), /Container with host-level privileges/);
  assert.match(fs.readFileSync(path.join(dir, '.archimaps/architecture.md'), 'utf8'), /## Risks\nOpen: 0 critical · \d+ high/);
});

test('finishRisks keeps scanner, analyst and derived risks sorted worst first', () => {
  const m = graph();
  m.risks = [{ id: 'AGENT-X:a', rule: 'AGENT-X', severity: 'low', category: 'security', title: 'x', components: [], confidence: 'confirmed', origin: 'analyst', evidence: ev(2) }];
  finishRisks(m, null);
  const ranks = m.risks.map((r) => ['critical', 'high', 'medium', 'low'].indexOf(r.severity));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
  assert.ok(m.risks.some((r) => r.id === 'AGENT-X:a'));
});
