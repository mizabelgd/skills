// What a reader acts on: alternatives kept apart, what is really required, the worst cautions first, one entry per problem,
// and an impact that follows the changed function instead of the whole file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cli, cliJson, LIB, readJson, tempProject } from './helpers.mjs';

const { parts, spread, bound } = await import(path.join(LIB, 'symbols.mjs'));

const load = (root) => ({ root, model: readJson(path.join(root, '.archimaps/model.json')), md: fs.readFileSync(path.join(root, '.archimaps/architecture.md'), 'utf8') });
const run = (files, analysis) => {
  const root = tempProject(files);
  if (analysis) (fs.mkdirSync(path.join(root, '.archimaps')), fs.writeFileSync(path.join(root, '.archimaps/analysis.json'), JSON.stringify(analysis)));
  cli(root, 'run', '--no-render');
  return load(root);
};

test('first run: alternatives stay apart, steps written in sentences count, prerequisites are quoted', () => {
  const { root, model, md } = run({
    'package.json': '{"name":"p"}',
    'docs/development-guide.md': [
      '# Development guide', '', '## Prerequisites', '', '- [Docker](https://x.dev/docker)', '- skaffold **2.0+**.', '- Clone the repository.', '  ```sh', '  git clone https://x.dev/r', '  ```', '',
      '## Option 1: Cloud', '', '1. Create it:', '', '   ```sh', '   gcloud container clusters create a', '   ```', '', '2. If the disk is full,', '   then run `skaffold run -p gcb` instead.', '',
      '## Option 2: Local cluster', '', '1. Launch a cluster with one of the following tools:', '', '    - To launch **Minikube**, with at least:', '        - 4 CPUs', '', '      ```shell', '      minikube start', '      ```', '', '    - To launch a **Kind** cluster:', '', '      ```shell', '      kind create cluster', '      ```', '',
      '2. Run `skaffold run` (slow the first time).', '', '3. Make sure it works:', '', '        kubectl get service web', '', '        make sure you see it', '', '## Cleanup', '', 'Run `skaffold delete`.', '',
    ].join('\n'),
  });
  assert.deepEqual(model.workflow.firstRun.map((c) => [c.run, c.option || null, c.either || null]), [
    ['git clone https://x.dev/r', null, null],
    ['gcloud container clusters create a', 'Option 1: Cloud', null],
    ['minikube start', 'Option 2: Local cluster', 'Minikube'],
    ['kind create cluster', 'Option 2: Local cluster', 'Kind'],
    ['skaffold run', 'Option 2: Local cluster', null],
    ['kubectl get service web', 'Option 2: Local cluster', null],
  ]);
  assert.deepEqual(model.workflow.needs.map((n) => n.name), ['Docker', 'skaffold 2.0+']);
  assert.match(cli(root, 'query', 'workflow'), /Then choose one:\n {2}- Option 1: Cloud: 1\. .*\n {2}- Option 2: Local cluster: 1\. `minikube start` \(:\d+, Minikube\) or `kind create cluster` \(:\d+, Kind\) 2\. `skaffold run`/);
  // The overview shows the way that needs no cloud account, and says where the other one is.
  assert.match(md, /Run it\*\*, Option 2: Local cluster[\s\S]*minikube start {3}# or: kind create cluster {2}# development-guide\.md:\d+\n {2}skaffold run/);
  assert.match(md, /Other ways to run it: Option 1: Cloud \(docs\/development-guide\.md:\d+\)/);
  assert.ok(!md.includes('gcloud container clusters create a'));
  assert.equal(model.validation.summary.schemaErrors, 0);
});

test('shipping: the release document and what starts a pipeline, apart from the first run', () => {
  const { root, model, md } = run({
    'package.json': '{"name":"p"}',
    'README.md': '# P\n\n## Run\n\n```\nnpm install\n```\n\n## Deploy\n\n```\nnode dist/main.js && npm run x\n```\n',
    'docs/releasing/README.md': '# Releasing\n\n## Alternative: by hand\n\n```sh\nexport TAG=v1 # the version\n./docs/releasing/make-release.sh\n```\n',
    '.github/workflows/release.yml': 'name: Release\non:\n  workflow_dispatch:\n    inputs:\n      version: {}\njobs:\n  r:\n    steps:\n      - run: |\n          bash ./docs/releasing/make-release.sh\n          gh pr create \\\n            --title x\n',
    Dockerfile: '# Build with `docker build -t p .`\nFROM node:20\nUSER node\n',
  });
  assert.deepEqual(model.workflow.firstRun.map((c) => c.run), ['npm install']);
  assert.deepEqual(model.workflow.ship.map((c) => c.run), ['node dist/main.js && npm run x', 'export TAG=v1', './docs/releasing/make-release.sh']);
  const all = cli(root, 'query', 'workflow');
  assert.match(all, /Pipeline \*\*Release\*\* .*starts by hand; asks for version; jobs r; runs `bash \.\/docs\/releasing\/make-release\.sh` \(:10\), `gh pr create`/);
  assert.match(all, /- Build: `docker build -t p \.` \(Dockerfile:1\)/);
  assert.match(cli(root, 'query', 'show', 'Release'), /Starts: by hand\nAsks for: version[\s\S]*Runs \(ship\): bash/);
});

test('needs: only variables the code stops without or the docs require', () => {
  const { model } = run({
    'package.json': JSON.stringify({ name: 'p', dependencies: { express: '4' } }),
    'src/a.js': "const must = process.env.MUST;\nif (!must) {\n  throw new Error('MUST');\n}\nconst port = process.env.API_PORT || 3000;\nconst flag = process.env.SOME_FLAG;\nfunction tracing() {\n  const c = process.env.COLLECTOR;\n  if (!c) throw new Error('x');\n}\n",
    'README.md': '# P\n\n## Setup\n\nThese are the required ones:\n\n```\nDATABASE_URL=\n```\n\nOptional:\n\n\n\n\n\n```\nLOG_LEVEL=\n```\n',
    'py/requirements.txt': 'flask==2\n',
    'py/app.py': 'import os\nKEY = os.environ["PY_KEY"]\ntry:\n    X = os.environ["PY_SOFT"]\nexcept KeyError:\n    X = None\n',
  });
  assert.deepEqual(model.workflow.needs.filter((n) => n.kind === 'env').map((n) => n.name).sort(), ['DATABASE_URL', 'MUST', 'PY_KEY']);
});

const claim = (text, line, importance) => ({ text, ...(importance ? { importance } : {}), evidence: [{ file: 'src/a.js', line }] });
test('cautions: what is marked high is always listed first, the rest is capped and counted by place', () => {
  const src = `${Array.from({ length: 60 }, (_, i) => `export const value${i} = ${i};`).join('\n')}\n`;
  const { root, md, model } = run({ 'package.json': '{"name":"p"}', 'src/a.js': src }, {
    analysisVersion: 1,
    annotations: { [`app:x/.`]: {} },
    areas: [{ name: 'Money', files: ['src/a.js'], cautions: [...Array.from({ length: 40 }, (_, i) => claim(`Detail number ${i}.`, i + 1)), claim('Trivia.', 50, 'low'), claim('Loses the order.', 55, 'high'), claim('Odd.', 56, 'urgent')] }],
  });
  const s = md.match(/## Careful with\n([\s\S]*?)\n\n/)[1].split('\n');
  assert.match(s[0], /^- \*\*Important\*\* · Money: Loses the order\./);
  assert.ok(!s.some((l) => /Trivia/.test(l)));
  assert.match(s[s.length - 1], /… \d+ more, not marked important, by place: Money \d+/);
  assert.match(cli(root, 'query', 'show', 'Money'), /Careful: Loses the order[\s\S]*Careful: Detail number 0/);
  assert.ok(model.validation.warnings.some((w) => /importance "urgent"/.test(w)));
});

test('one entry per problem: a fallback in several files, and the analyst explaining it, at the higher severity', () => {
  const files = { 'package.json': '{"name":"p"}', 'src/a.js': "export const a = process.env.JWT_SECRET || 'dev-only-fallback';\n", 'src/b.js': "export const b = process.env.JWT_SECRET || 'dev-only-fallback';\n" };
  const bare = run(files).model.risks.filter((r) => r.rule === 'SEC-SECRET-LITERAL');
  assert.deepEqual(bare.map((r) => r.evidence.map((e) => e.file)), [['src/a.js', 'src/b.js']]);
  const { model } = run(files, { analysisVersion: 1, risks: [{ rule: 'default-secret', severity: 'medium', category: 'security', title: 'Tokens can be forged', evidence: [{ file: 'src/b.js', line: 1 }] }] });
  const sec = model.risks.filter((r) => r.category === 'security');
  assert.deepEqual(sec.map((r) => [r.title, r.severity, r.evidence.length]), [['Tokens can be forged', bare[0].severity, 2]]);
  assert.equal(model.validation.summary.schemaErrors, 0);
});

test('a question the analyst answered is closed; status does not cry stale without a change', () => {
  const files = { 'package.json': JSON.stringify({ name: 'p', dependencies: { axios: '1', pg: '8' } }), 'src/api.js': "import axios from 'axios';\nimport pg from 'pg';\nexport const api = axios.create({ baseURL: cfg.url });\napi.get('/orders');\nexport const db = pg;\n" };
  const before = run(files);
  const unit = before.model.components.find((c) => c.id.startsWith('app:')).id;
  assert.ok(before.model.unknowns.some((u) => / → API$/.test(u.subject)) && before.model.unknowns.some((u) => / → PostgreSQL$/.test(u.subject)));
  const ev = [{ file: 'src/api.js', line: 3 }];
  fs.writeFileSync(path.join(before.root, '.archimaps/analysis.json'), JSON.stringify({
    analysisVersion: 1,
    annotations: { [unit]: { responsibilities: 'Reads orders.', evidence: ev } },
    components: [{ id: 'ext:backend', name: 'Backend', kind: 'external-api', confidence: 'confirmed', evidence: ev }, { id: 'database:p/main', name: 'Main', kind: 'database', tech: ['PostgreSQL'], confidence: 'confirmed', evidence: ev }],
    relations: ['ext:backend', 'database:p/main'].map((to) => ({ kind: 'runtime-call', from: unit, to, confidence: 'confirmed', evidence: ev })),
  }));
  cli(before.root, 'seal');
  cli(before.root, 'build');
  const { model } = load(before.root);
  assert.deepEqual(model.unknowns.filter((u) => / → /.test(u.subject)), []);
  assert.doesNotMatch(cli(before.root, 'status'), /may be out of date/);
});

test('impact follows the changed function: importers, requests and tests that use it, and no others', () => {
  const root = tempProject({
    'package.json': JSON.stringify({ name: 'p', dependencies: { express: '4' }, devDependencies: { vitest: '3' } }),
    'src/service.ts': "const row = (x) => x;\nexport const list = () => row(1);\nexport const add = () => 2;\nexport default add;\n",
    'src/index.ts': "export { list, add as create } from './service';\n",
    'src/routes.ts': "import { Router } from 'express';\nimport { list, create } from './index';\nconst router = Router();\nrouter.get('/items', (q, r) => r.json(list()));\nrouter.post('/items', (q, r) => r.json(create()));\nexport default router;\n",
    'src/main.ts': "import express from 'express';\nimport routes from './routes';\nconst app = express();\napp.use(routes);\napp.get('/health', (q, r) => r.send('ok'));\n",
    'src/other.ts': "import add from './service';\nexport const other = add;\n",
    'src/list.test.ts': "import { list } from './service';\nlist();\n",
    'src/add.test.ts': "import { add } from './service';\nadd();\n",
  });
  cli(root, 'run', '--no-render');
  const ask = (...f) => cliJson(root, 'query', 'impact', ...f, '--full').code;
  const requests = (c) => c.requests.map((r) => `${r.method} ${r.path}`).sort();
  const one = ask('src/service.ts#row');
  assert.deepEqual(requests(one), ['GET /items']);
  assert.deepEqual(one.tests.map((t) => t.file), ['src/list.test.ts']);
  assert.ok(one.files.some((f) => f.file === 'src/main.ts') && !one.files.some((f) => f.file === 'src/other.ts'));
  assert.deepEqual(requests(ask('src/service.ts')), ['GET /items', 'POST /items'], 'GET /health does not use the service');
  assert.deepEqual(requests(ask('src/main.ts')), ['GET /health']);
  assert.match(cli(root, 'query', 'impact', 'src/service.ts#nope'), /Not declared at the top level of the file: nope/);

  // Uncommitted changes: git says which lines, so which functions
  const git = (...a) => assert.equal(spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a]).status, 0);
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'x');
  fs.writeFileSync(path.join(root, 'src/service.ts'), fs.readFileSync(path.join(root, 'src/service.ts'), 'utf8').replace('=> 2', '=> 3'));
  assert.deepEqual(requests(cliJson(root, 'query', 'impact', '--full').code), ['POST /items']);
});

test('impact: several requests in one function, namespace and dynamic imports, Go packages, copies, data files', () => {
  const root = tempProject({
    'package.json': JSON.stringify({ name: 'p', dependencies: { express: '4' } }),
    'src/s.js': 'export function one() {}\nexport function two() {}\n',
    'src/reg.js': "import * as s from './s.js';\nexport function register(app) {\n  app.get('/one', () => s.one());\n  app.get('/two', () => s.two());\n}\n",
    'src/lazy.js': "export const routes = [{ load: () => import('./s.js') }];\n",
    'src/app.js': "import express from 'express';\nimport { register } from './reg.js';\nconst app = express();\nregister(app);\n",
    'src/products.json': '[{"id": "AB12CD34"}]',
    'src/seed.js': "const first = 'AB12CD34';\nexport default first;\n",
    'a/go.mod': 'module a\n\ngo 1.22\n',
    'a/main.go': 'package main\n\nimport (\n\t"fmt"\n\n\t"a/money"\n)\n\nfunc total() {\n\tmoney.Sum(1)\n}\n\nfunc main() {\n\tfmt.Println(1)\n}\n',
    'a/money/money.go': 'package money\n\nfunc Sum(x int) int { return add(x) }\n\nfunc Neg(x int) int { return -x }\n\nfunc add(x int) int { return x }\n',
    'b/go.mod': 'module b\n\ngo 1.22\n',
    'b/money/money.go': 'package money\n\nfunc Sum(x int) int { return add(x) }\n\nfunc Neg(x int) int { return -x }\n\nfunc add(x int) int { return x }\n',
  });
  cli(root, 'run', '--no-render');
  const ask = (f) => cliJson(root, 'query', 'impact', f, '--full').code;
  const two = ask('src/s.js#two');
  assert.deepEqual(two.requests.map((r) => r.path), ['/two']);
  assert.ok(two.files.some((f) => f.file === 'src/lazy.js'), 'a dynamic import takes the whole file');
  assert.deepEqual(ask('a/money/money.go#add').files.map((f) => f.file), ['a/main.go']);
  assert.deepEqual(ask('a/money/money.go#Neg').files, []);
  assert.match(ask('a/money/money.go').twins[0].twin, /b\/money\/money\.go$/);
  assert.match(cli(root, 'query', 'impact', 'src/products.json'), /written in other files \(1\)[\s\S]*src\/seed\.js:1: AB12CD34/);
});

test('symbols: what cannot be read counts as the whole file', () => {
  assert.equal(parts('a.vue', '<script>import x from "y"</script>'), null);
  assert.ok(spread(null, new Set(['a']), new Set()).core.has('*'));
  const cjs = parts('a.js', "const a = 1;\nfunction f() { return a; }\nmodule.exports = { f };\n");
  assert.ok(spread(cjs, new Set(['a']), new Set()).core.has('*'));
  const all = parts('b.js', "export * from './a';\n");
  assert.deepEqual([...bound(all, 1, new Set(['x', 'default'])).exported], ['x']);
});

test('telemetry is not a link of a synchronous chain', async () => {
  const { deriveRisks } = await import(path.join(LIB, 'risks.mjs'));
  const c = (id, tech = []) => ({ id, name: id, kind: 'service', tech, confidence: 'confirmed' });
  const r = (from, to) => ({ id: `${from}-${to}`, kind: 'runtime-call', from, to, mode: 'sync', confidence: 'confirmed', evidence: [{ file: 'x', line: 1 }] });
  const chain = (last) => deriveRisks({ components: ['a', 'b', 'c'].map((x) => c(x)).concat(c(last)), relations: [r('a', 'b'), r('b', 'c'), r('c', last)] }).filter((x) => x.rule === 'ARCH-LONG-SYNC-CHAIN').length;
  assert.equal(chain('d'), 1);
  assert.equal(chain('opentelemetrycollector'), 0);
});
