// Defects reported by analysts who used the skill on real repositories.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cli, cliJson, LIB, readJson, tempProject } from './helpers.mjs';

const { claimsToCheck } = await import(path.join(LIB, 'insights.mjs'));
const { redact } = await import(path.join(LIB, 'redact.mjs'));
const { parts } = await import(path.join(LIB, 'symbols.mjs'));

/** analysis: the overlay, or a function of the first model that returns it (ids carry the name of the temporary folder). */
const run = (files, analysis, root = tempProject(files)) => {
  if (typeof analysis === 'function') analysis = analysis(run(files, null, root).model);
  if (analysis) (fs.mkdirSync(path.join(root, '.archimaps'), { recursive: true }), fs.writeFileSync(path.join(root, '.archimaps/analysis.json'), JSON.stringify(analysis)));
  cli(root, 'run', '--no-render');
  return { root, model: readJson(path.join(root, '.archimaps/model.json')), md: fs.readFileSync(path.join(root, '.archimaps/architecture.md'), 'utf8') };
};

test('seal: the numbers of a list are not counts, real counts still are', () => {
  const check = (where) => claimsToCheck({ guide: { changes: [{ task: 't', where, evidence: [] }] } }, () => '');
  assert.equal(check('1. Edit the route. 2. Add the test. 3. Run it.').length, 0);
  assert.equal(check('It has 21 screens. Add another.').length, 1);
  assert.equal(check('1. Edit the 4 copies. 2. Run it.').length, 1);
});

test('redact: a function named after a token is code; a value is still masked', () => {
  assert.equal(redact('const generateToken = (id: number): string =>'), 'const generateToken = (id: number): string =>');
  assert.match(redact('const token = abcd1234'), /\*\*\*/);
  assert.match(redact('password = "(hunter2"'), /\*\*\*/);
});

test('symbols: module.exports = function name declares the name', () => {
  assert.deepEqual(parts('charge.js', 'module.exports = function charge(x) {\n  return x;\n};\n').statements.flatMap((s) => s.declares), ['charge']);
});

const PG = { 'package.json': JSON.stringify({ name: 'shop', dependencies: { express: '4', pg: '8', axios: '1' } }), 'src/server.js': "const { Pool } = require('pg');\nconst app = require('express')();\nconst pool = new Pool({ connectionString: process.env.DATABASE_URL });\napp.get('/orders', (q, r) => r.json([]));\napp.post('/orders', (q, r) => r.json({}));\n", 'src/seed.js': "const { Pool } = require('pg');\nnew Pool();\n" };

test('overview: requests by handler file, no HTTP client nobody imports', () => {
  const { model, md } = run(PG);
  assert.match(md, /## Requests it answers.*\n- `src\/server\.js`: GET \/orders \(:4\), POST \/orders \(:5\)/);
  assert.ok(!model.components.find((c) => c.id.startsWith('app:')).tech.includes('axios'));
});

test('suppress: reaches derived risks, and an id that matches nothing is reported', () => {
  const e = (line, file = 'src/server.js') => [{ file, line }];
  const unitOf = (m) => m.components.find((c) => c.id.startsWith('app:')).id;
  const analysis = (unit) => ({
    components: [{ id: 'database:x', name: 'orders db', kind: 'database', evidence: e(3) }, { id: 'job:seed', name: 'seed', kind: 'job', parent: unit, evidence: e(2, 'src/seed.js') }, { id: 'job:other', name: 'other', kind: 'job', evidence: e(2, 'src/seed.js') }],
    relations: [unit, 'job:seed'].map((from) => ({ from, to: 'database:x', kind: 'runtime-call', confidence: 'confirmed', evidence: e(3) })),
  });
  const shared = (m) => m.risks.filter((r) => r.rule === 'ARCH-SHARED-DATASTORE' && r.components.includes('database:x'));
  const own = run(PG, (m) => analysis(unitOf(m))).model;
  assert.equal(own.relations.filter((r) => r.to === 'database:x').length, 2, 'both callers are in the model');
  assert.equal(shared(own).length, 0, 'a unit and its own job are one owner');
  const both = (m) => {
    const a = analysis(unitOf(m));
    a.relations.push({ from: 'job:other', to: 'database:x', kind: 'runtime-call', confidence: 'confirmed', evidence: e(3) });
    return a;
  };
  const before = run(PG, both);
  const [risk] = shared(before.model);
  assert.ok(risk);
  const { model } = run(PG, { ...both(before.model), suppress: [{ id: risk.id, reason: 'same team' }, { id: 'gone:1', reason: 'typo' }] }, before.root);
  assert.equal(shared(model).length, 0);
  assert.ok(model.validation.suppressed.some((s) => s.id === risk.id));
  assert.ok(model.validation.warnings.some((w) => /"gone:1": matches nothing/.test(w)));
});

test('impact: tests that import another part of a reached file are named', () => {
  const { root } = run({
    'package.json': '{"name":"p","devDependencies":{"jest":"29"}}',
    'src/mapper.js': 'export const shape = (x) => x;\n',
    'src/service.js': "import { shape } from './mapper';\nexport const list = () => shape(1);\n\nexport const remove = () => 2;\n",
    'src/service.test.js': "import { remove } from './service';\ntest('r', () => remove());\n",
  });
  const text = cli(root, 'query', 'impact', 'src/mapper.js');
  assert.match(text, /no test imports what uses this change/);
  assert.match(text, /- src\/service\.test\.js: imports src\/service\.js \(line 1\)/);
});

test('env: membership tests, lowercase configuration and the start command of an image', () => {
  const { model } = run({
    'requirements.txt': 'flask\n', 'app.py': 'import os\nif "TRACING" in os.environ:\n    print(1)\n',
    Dockerfile: 'FROM python:3\nENV PORT=80\nENTRYPOINT run --host="${FRONT_ADDR}" \\\n  -u "${USERS:-10}" -p "${PORT}"\n',
  });
  const env = Object.fromEntries(model.components.flatMap((c) => c.env || []).map((v) => [v.name, v.required]));
  assert.equal(env.TRACING, false);
  assert.ok('FRONT_ADDR' in env);
  assert.equal(env.USERS, false);
  assert.ok(!('PORT' in env));
});

test('workflow: e2e projects, checks in CI, and the pipeline a release document names', () => {
  const { root, model, md } = run({
    'package.json': '{"name":"p","scripts":{"generate":"plop"}}',
    'e2e/project.json': '{"name":"e2e","targets":{"e2e":{"executor":"@nx/jest:jest"}}}',
    'docs/releasing/README.md': '# Releasing\n\n## Start it\n\nRun the **Release Builder** workflow.\n\n## By hand\n\n```sh\n./make-release.sh\n```\n',
    '.github/workflows/r.yml': 'name: Release Builder\non: workflow_dispatch\njobs:\n  r:\n    steps:\n      - uses: hashicorp/setup-terraform@v3\n      - run: kubectl kustomize .\n',
  });
  assert.match(md, /`npx nx e2e e2e`/);
  assert.match(md, /\*\*Ship\*\*: pipeline \*\*Release Builder\*\*, for "Start it"/);
  const all = cli(root, 'query', 'workflow');
  assert.match(all, /Other scripts: `npm run generate`/);
  assert.match(all, /Ship, by a pipeline the release document names under "Start it": \*\*Release Builder\*\*/);
  assert.match(all, /CI runs: `kubectl kustomize \.`/);
  assert.ok(!/deploys to Terraform/.test(md + all));
  assert.equal(model.validation.summary.schemaErrors, 0);
});

test('names: the image and the open questions follow the unit; a recipe is a list with all its places', () => {
  const files = { ...PG, Dockerfile: 'FROM node:20\nUSER node\n' };
  const { model, md } = run(files, (m) => ({
    annotations: { [m.components.find((c) => c.id.startsWith('app:')).id]: { name: 'orders-api' } },
    guide: { changes: [{ task: 'Add a request', where: '1. Add the route. 2. Run it.', evidence: [{ file: 'src/server.js', line: 4 }, { file: 'src/seed.js', line: 2 }] }] },
  }));
  assert.ok(model.components.some((x) => x.kind === 'container'));
  for (const c of model.components.filter((x) => x.kind === 'container')) assert.equal(c.name, 'orders-api image');
  assert.ok(model.unknowns.length && model.unknowns.every((u) => u.subject.startsWith('orders-api')));
  assert.match(md, /- \*\*Add a request\*\* \(src\/server\.js:4, src\/seed\.js:2\)\n {2}1\. Add the route\.\n {2}2\. Run it\./);
});
