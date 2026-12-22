// A single application (SPA or API): routes against outbound calls, impact by file, noise, how to run it, whole sentences.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cli, cliJson, LIB, readJson, tempProject } from './helpers.mjs';

const { sentences } = await import(path.join(LIB, 'context.mjs'));
const { requestPath } = await import(path.join(LIB, 'detectors/http-verbs.mjs'));

const run = (files) => {
  const root = tempProject(files);
  cli(root, 'run', '--no-render');
  return { root, model: readJson(path.join(root, '.archimaps/model.json')), md: fs.readFileSync(path.join(root, '.archimaps/architecture.md'), 'utf8') };
};
const unit = (model) => model.components.find((c) => c.id.startsWith('app:'));
const served = (model) => (unit(model).interfaces || []).filter((i) => i.type === 'http').map((i) => `${i.method} ${i.path}`).sort();
const sent = (model) => (unit(model).calls || []).map((x) => `${x.method} ${x.path}`).sort();

const SPA = {
  'package.json': JSON.stringify({ name: 'spa', scripts: { dev: 'next dev', build: 'next build', test: 'vitest', 'test:e2e': 'playwright test', deploy: 'x --token=abcdefghijk123' }, dependencies: { next: '15', react: '19' }, devDependencies: { vitest: '3', '@playwright/test': '1' } }, null, 2),
  'README.md': '# Spa\n\n## Como rodar\n\n```\n## Deploy inside a fence\n```\n\n## Publicação\n',
  'src/lib/http.ts': 'const BASE = process.env.API_URL;\nexport async function request<T>(p: string, init?: RequestInit): Promise<T> {\n  return (await fetch(`${BASE}${p}`, init)).json();\n}\n',
  'src/lib/api.ts': "import { request } from './http';\nexport const api = {\n  get: <T>(p: string) => request<T>(p),\n  post: <T>(p: string, b?: unknown) => request<T>(p, { method: 'POST' }),\n};\n",
  'src/lib/index.ts': "export { api } from './api';\nexport { request } from './http';\n",
  'src/app/page.tsx': "import { QueuesPage } from '@/components/pages/QueuesPage';\nexport default function Page() { return <QueuesPage />; }\n",
  'src/components/pages/QueuesPage.tsx': [
    "import { api, request } from '@/lib';",
    "import type { Ctx } from '../../store/ctx';",
    'export function QueuesPage() {',
    "  api.get<Queue[]>('/queues');",
    '  api.get<Record<string, Item[]>>(',
    '    `/queues/${id}/items?${qs}`,',
    '  );',
    "  api.post('/scheduler/trigger', body);",
    "  request<User>('/users/me');",
    "  cache.get('/not-a-call');",
    '  return null;',
    '}',
  ].join('\n'),
  'src/components/pages/QueuesPage.test.tsx': "import { api } from '@/lib';\napi.delete('/from-a-test');\n",
  'src/store/ctx.ts': "import { QueuesPage } from '../components/pages/QueuesPage';\nexport type Ctx = { a: 1 };\nexport const x = QueuesPage;\n",
  'e2e/login.spec.ts': "test('x', () => {});\n",
};

test('requests a SPA sends are calls, not endpoints it serves, and do not make it full-stack', () => {
  const { root, model, md } = run(SPA);
  assert.deepEqual(served(model), []);
  assert.deepEqual(sent(model), ['GET /queues', 'GET /queues/:param/items', 'GET /users/me', 'POST /scheduler/trigger']);
  assert.ok(unit(model).calls.every((x) => x.confidence === 'confirmed' && x.evidence[0].file === 'src/components/pages/QueuesPage.tsx'));
  assert.equal(unit(model).kind, 'frontend');
  assert.match(md, /`src\/components\/pages\/QueuesPage\.tsx`: .*POST \/scheduler\/trigger/);
  assert.match(cli(root, 'query', 'calls', 'scheduler'), /POST \/scheduler\/trigger ● — .*QueuesPage\.tsx:8/);
  assert.equal(model.validation.summary.schemaErrors, 0);
});

test('a router is a route whatever its name, across files, and next to outbound calls', () => {
  const { model } = run({
    'package.json': JSON.stringify({ name: 'srv', dependencies: { express: '4', axios: '1' } }),
    'src/router.js': "import { Router } from 'express';\nexport const api = Router();\nexport default api;\n",
    'src/index.js': "import express from 'express';\nimport { api } from './router.js';\nconst web = express();\nweb.get('/health', (req, res) => res.send('ok'));\napi.get('/orders', list);\napi.post(\n  '/orders',\n  create,\n);\n",
    'src/plugin.js': "module.exports = (app) => {\n  app.get('/late', handler);\n};\n",
    'src/billing.js': "import axios from 'axios';\nconst client = axios.create({ baseURL: process.env.BILLING_URL });\nexport const charge = (b) => client.post('/charges', b);\n",
  });
  assert.deepEqual(served(model), ['GET /health', 'GET /late', 'GET /orders', 'POST /orders']);
  assert.deepEqual(sent(model), ['POST /charges']);
});

test('Go: routes with a prefix and named methods; reading a header or fetching a URL is not a route', () => {
  const { model } = run({
    'go.mod': 'module shop\n\ngo 1.22\n',
    'main.go': 'package main\n\nfunc main() {\n\tr.HandleFunc(base+"/cart", view).Methods(http.MethodGet, http.MethodHead)\n\tr.HandleFunc(base+"/cart", add).Methods("POST")\n\tmux.HandleFunc("GET /items/{id}", item)\n\tmux.Handle("/static/", files)\n\tg.GET("/ping", ping)\n}\n',
    'handlers.go': 'package main\n\nfunc h() {\n\tref := r.Header.Get("referer")\n\tq := r.URL.Query().Get("/x")\n}\n',
  });
  assert.deepEqual(served(model), ['ANY /static/', 'GET /cart', 'GET /items/{id}', 'GET /ping', 'POST /cart']);
});

test('package manager from the nearest lockfile, tests counted by code files, unscanned files said to be unknown', () => {
  const { root, md, model } = run({
    'package.json': JSON.stringify({ name: 'w', scripts: { dev: 'vite' }, dependencies: { '@prisma/client': '6' } }, null, 2),
    'yarn.lock': '# yarn lockfile v1\n',
    'tsconfig.spec.json': '{}',
    'src/index.ts': "import { db } from './testing/mocks/db';\nexport const x = db;\n",
    'src/index.test.ts': 'test();\n',
    'src/testing/mocks/db.ts': 'export const db = 1;\n',
    'prisma/schema.prisma': 'datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n',
  });
  assert.match(md, /`yarn run dev`/);
  assert.match(md, /test files: beside the code \(1\)/);
  assert.match(cli(root, 'query', 'impact', 'src/testing/mocks/db.ts'), /Reached through imports: 1 file\(s\)[\s\S]*src\/index\.ts: uses db/);
  assert.ok(unit(model).env.some((v) => v.name === 'DATABASE_URL' && v.reads[0].file === 'prisma/schema.prisma'));
});

test('a placeholder test script and a transitive test package are not how the project is tested', () => {
  const pipes = Object.fromEntries([...'abcdefghijklmn'].map((n) => [`.github/workflows/${n}.yml`, 'on: push\njobs:\n  x: {}\n']));
  const { root, md, model } = run({
    'package.json': JSON.stringify({ name: 'w', scripts: { start: 'node .', test: 'echo "Error: no test specified" && exit 1' } }, null, 2),
    'load/requirements.txt': 'locust==2.0\n    # via -r requirements.in\npytest==8.0\n    # via locust\n',
    ...pipes,
  });
  assert.deepEqual(model.workflow.commands.map((c) => c.name), ['start']);
  assert.deepEqual(model.workflow.tests.runners, []);
  assert.match(md, /\*\*Pipelines\*\*: 14, none seen deploying/);
  assert.match(cli(root, 'query', 'workflow'), /Pipeline \*\*a\*\* \(\.github\/workflows\/a\.yml:1\): starts on push; jobs x/);
});

test('request paths: parameters, query strings and glued interpolations', () => {
  assert.equal(requestPath('/a/${id}/b?x=${y}'), '/a/:param/b');
  assert.equal(requestPath('/a${qs}'), '/a');
  assert.equal(requestPath('/'), '/');
});

test('impact and dependents answer for a file inside a single unit', () => {
  const root = tempProject(SPA);
  fs.mkdirSync(path.join(root, '.archimaps'));
  fs.writeFileSync(path.join(root, '.archimaps/analysis.json'), JSON.stringify({
    areas: [{ name: 'Queues', files: ['src/components'], responsibilities: 'Queues.' }],
    useCases: [{ name: 'Trigger', confidence: 'confirmed', steps: [{ title: 'Press', evidence: [{ file: 'src/components/pages/QueuesPage.tsx', line: 8 }] }, { title: 'Send', evidence: [{ file: 'src/lib/api.ts', line: 4 }] }] }],
  }));
  cli(root, 'run', '--no-render');
  const { code } = cliJson(root, 'query', 'impact', 'src/lib/api.ts');
  assert.deepEqual(code.files.filter((f) => f.depth === 1).map((f) => f.file), ['src/lib/index.ts']);
  assert.ok(code.screens.some((s) => s.file === 'src/components/pages/QueuesPage.tsx'));
  assert.deepEqual(code.areas.map((a) => a.name), ['Queues']);
  assert.deepEqual(code.useCases[0].steps.map((s) => s.title), ['Send'], 'a step two imports away is not claimed');
  assert.deepEqual(code.requests.map((r) => r.path), ['/']);
  assert.ok(!code.files.some((f) => /test/.test(f.file)));
  assert.match(cli(root, 'query', 'dependents', 'src/lib/http.ts'), /src\/lib\/api\.ts — .*api\.ts:1/);
  assert.match(cli(root, 'query', 'dependencies', 'src/lib/api.ts'), /src\/lib\/http\.ts/);
  // the working tree is read, not the last build
  fs.writeFileSync(path.join(root, 'src/lib/new.ts'), "import { api } from './api';\nexport const z = api;\n");
  assert.match(cli(root, 'query', 'dependents', 'src/lib/api.ts'), /src\/lib\/new\.ts/);
});

test('an import of types closes no cycle; an import of values does', () => {
  const cycles = (m) => m.risks.filter((r) => r.rule === 'ARCH-CODE-CYCLE').length;
  assert.equal(cycles(run(SPA).model), 0);
  const page = 'src/components/pages/QueuesPage.tsx';
  assert.equal(cycles(run({ ...SPA, [page]: SPA[page].replace('import type { Ctx }', 'import {\n  type Ctx,\n}') }).model), 0);
  assert.equal(cycles(run({ ...SPA, [page]: SPA[page].replace('import type { Ctx }', 'import { type Ctx, x }') }).model), 1);
});

test('the same question asked by several files is one unknown with every place', () => {
  const { model } = run({
    'package.json': JSON.stringify({ name: 'web', dependencies: { react: '19' } }),
    'src/a.js': 'const B = process.env.API_URL;\nexport const a = () => fetch(`${B}/a`);\n',
    'src/b.js': 'const B = process.env.API_URL;\nexport const b = () => fetch(`${B}/b`);\n',
  });
  const u = model.unknowns.filter((x) => /API_URL/.test(x.subject));
  assert.equal(u.length, 1);
  assert.equal(u[0].evidence.length, 2);
});

test('labels in translation files are not secrets; passwords elsewhere and real tokens still are', () => {
  const token = ['ghp', 'a1b2c3d4e5f6g7h8i9j0k1l2'].join('_'); // split, so this file holds no token
  const { model } = run({
    'package.json': JSON.stringify({ name: 'w', dependencies: { jsonwebtoken: '^9.0.0' } }, null, 2),
    'src/i18n/pt.ts': `export const pt = {\n  password: 'Senha',\n  clientSecret: 'Segredo-do-cliente',\n  token: '${token}',\n};\n`,
    'locales/en.json': '{\n  "password": "Your password"\n}\n',
    'src/form.ts': "export const f = { password: 'Contraseña', secret: 'secret' };\n",
    '.github/workflows/ci.yml': 'on: push\npermissions:\n  id-token: write\njobs:\n  t:\n    env:\n      MYSQL_ROOT_PASSWORD: hunter22\n',
    'src/db.ts': "export const db = { password: 'hunter22' };\n",
  });
  const at = model.risks.filter((r) => /^SEC-SECRET/.test(r.rule)).map((r) => `${r.rule} ${r.evidence[0].file}:${r.evidence[0].line}`).sort();
  assert.deepEqual(at, ['SEC-SECRET-LITERAL .github/workflows/ci.yml:7', 'SEC-SECRET-LITERAL src/db.ts:1', 'SEC-SECRET-TOKEN src/i18n/pt.ts:4']);
});

test('pipelines are found in their folders and by content; templates and other YAML are not', () => {
  const { model } = run({
    'package.json': '{"name":"p"}',
    '.azuredevops/pipelines/build.yaml': 'trigger: [main]\nstages:\n- stage: B\n  jobs:\n  - job: compile\n    steps:\n    - script: npm run build\n',
    '.azuredevops/templates/steps.yaml': 'parameters:\n  a: 1\nsteps:\n- script: x\n',
    'pipelines/etl.yaml': 'source: s3\njobs: 3\n',
  });
  const p = model.components.filter((c) => c.kind === 'pipeline');
  assert.deepEqual(p.map((c) => [c.name, c.tech[0], c.properties.jobs]), [['build', 'Azure Pipelines', ['compile']]]);
});

test('architecture.md says how to run, test and ship, with evidence and without secrets', () => {
  const { root, md } = run(SPA);
  assert.match(md.match(/## Run, test, ship\n[\s\S]*?\n\n/)[0], /did not run these commands[\s\S]*\*\*Test\*\*: `npm run test`, `npm run test:e2e`/);
  const s = cli(root, 'query', 'workflow');
  assert.match(s, /did not run these commands/);
  assert.match(s, /- Run: `npm run dev` = `next dev` \(package\.json:4\)/);
  assert.match(s, /- Test: `npm run test` .*; `npm run test:e2e`/);
  assert.match(s, /1 in `e2e\/`, 1 in files beside the code; with Playwright .*Vitest/);
  assert.match(s, /Como rodar \(README\.md:3\), Publicação \(README\.md:9\)/);
  assert.doesNotMatch(s, /inside a fence/);
  assert.doesNotMatch(JSON.stringify(run(SPA).model), /abcdefghijk123/);
});

test('architecture.md never cuts an instruction, and lists lifecycles and what the claims are worth', () => {
  const root = tempProject(SPA);
  const where = `Add the page file and register it in the switch. ${'More detail. '.repeat(25)}Forgetting the switch falls back to the Dashboard in silence.`;
  const evidence = [{ file: 'src/lib/api.ts', line: 2 }];
  fs.mkdirSync(path.join(root, '.archimaps'));
  fs.writeFileSync(path.join(root, '.archimaps/analysis.json'), JSON.stringify({
    guide: { overview: 'X.', changes: [{ task: 'Add a screen', where, evidence }] },
    lifecycles: [{ name: 'Note', entity: 'notes', states: ['draft', 'published', 'archived'], transitions: [{ from: 'draft', to: 'published', trigger: 'publish', evidence }] }],
  }));
  cli(root, 'run', '--no-render');
  const md = fs.readFileSync(path.join(root, '.archimaps/architecture.md'), 'utf8');
  // Long prose becomes one sentence per line; not one of them is lost.
  for (const x of ['Add the page file and register it in the switch.', 'Forgetting the switch falls back to the Dashboard in silence.']) assert.ok(md.includes(`  - ${x}`), x);
  assert.equal(md.split('  - More detail.').length - 1, 25);
  assert.match(md, /- \*\*Note\*\* \(notes\): draft → published on publish \(src\/lib\/api\.ts:2\)\. No transition found for: archived/);
  assert.match(md, /written by an analyst: .*not machine-checked/);
  assert.match(md, /● confirmed in the code/);
  assert.equal(sentences('One is here. Two is here. Three.', 26), 'One is here. Two is here.');
  assert.equal(sentences('A single long sentence stays whole', 5), 'A single long sentence stays whole');
});

test('first run: README commands in order, what is needed, a missing script marked, cleaning up left out', () => {
  const { md, model } = run({
    'package.json': JSON.stringify({ name: 'w', engines: { node: '>=20' }, scripts: { dev: 'vite', test: 'vitest' } }, null, 2),
    '.env.example': 'API_URL=\n',
    'README.md': '# W\n\n## Get Started\n\n```bash\n$ cp .env.example .env\nnpm install  # once\nnpm run seed\nadded 12 packages\n```\n\n### `npm run dev`\n\n```json\nnpm: 1\n```\n\n## Usage\n\n```\ndocker compose \\\n  up -d\ndocker compose down\n```\n\n## Deploy\n\n```\nkubectl apply -f x\n```\n',
  });
  assert.deepEqual(model.workflow.firstRun.map((c) => [c.run, Boolean(c.missing)]), [['cp .env.example .env', false], ['npm install', false], ['npm run seed', true], ['npm run dev', false], ['docker compose up -d', false]]);
  assert.deepEqual(model.workflow.needs.map((n) => `${n.kind} ${n.name}`), ['tool Node', 'env-file .env.example']);
  assert.match(md, /npm run seed {2}# README\.md:\d+; no package\.json has this script/);
  assert.equal(model.validation.summary.schemaErrors, 0);
});

test('CI: test commands with the folders they run in, through loops, cd and working-directory', () => {
  const { model } = run({
    'package.json': '{"name":"p"}',
    '.github/workflows/ci.yml': 'on: push\njobs:\n  t:\n    steps:\n    - name: Go\n      run: |\n        for S in "a" "b"; do\n          pushd "src/$S"\n          go test ./...\n          popd\n        done\n        echo go test\n    - run: cd web && npm run test:unit\n    - working-directory: api\n      run: pytest -q\n    - run: npm run lint\n    - run: npm publish\n',
  });
  assert.deepEqual(model.workflow.ci.map((c) => [c.purpose, c.run, c.dirs || [], c.evidence[0].line]), [['test', 'go test ./...', ['src/a', 'src/b'], 9], ['test', 'npm run test:unit', ['web'], 13], ['test', 'pytest -q', ['api'], 15], ['check', 'npm run lint', [], 16], ['ship', 'npm publish', [], 17]]);
});

test('impact lists the tests that reach a file, through helpers, and says when it cannot know', () => {
  const { root } = run({
    'package.json': JSON.stringify({ name: 'w' }),
    'src/price.ts': 'export const price = 1;\n',
    'src/cart.ts': "import { price } from './price';\nexport const cart = price;\n",
    'src/alone.ts': 'export const alone = 1;\n',
    'src/__tests__/cart.test.ts': "import { cart } from '../cart';\n",
    'tests/setup.ts': "import { price } from '../src/price';\nexport const p = price;\n",
    'tests/flow.test.ts': "import { p } from './setup';\n",
    'e2e/login.spec.ts': "test('x', () => {});\n",
    'svc/go.mod': 'module svc\n\ngo 1.22\n',
    'svc/money/money.go': 'package money\n',
    'svc/money/money_test.go': 'package money\n',
    'svc/main.go': 'package main\n',
  });
  const tests = (f) => cliJson(root, 'query', 'impact', f, '--full').code.tests.map((t) => [t.file, t.basis, t.depth]);
  assert.deepEqual(tests('src/price.ts'), [['src/__tests__/cart.test.ts', 'imports', 2], ['tests/flow.test.ts', 'imports', 2]]);
  assert.deepEqual(tests('src/alone.ts'), []);
  assert.deepEqual(tests('svc/money/money.go'), [['svc/money/money_test.go', 'package', undefined]]);
  assert.deepEqual(tests('svc/main.go'), [['svc/money/money_test.go', 'project', undefined]]);
  assert.match(cli(root, 'query', 'impact', 'src/alone.ts'), /Tests that reach it \(0\)[\s\S]*1 test file\(s\) work through a browser.*login\.spec/);
});

test('gRPC: who serves and who calls, from the stubs; copies of the proto serve nothing', () => {
  const proto = 'syntax = "proto3";\npackage shop;\nservice CartService {\n  rpc GetCart(A) returns (B) {}\n  rpc AddItem(A) returns (B) {}\n}\n';
  const { root, model } = run({
    'protos/shop.proto': proto,
    'cart/go.mod': 'module cart\n\ngo 1.22\n',
    'cart/main.go': 'package main\n\nimport pb "cart/genproto"\n\nfunc main() {\n\tpb.RegisterCartServiceServer(srv, svc)\n}\n',
    'web/package.json': JSON.stringify({ name: 'web', dependencies: { '@grpc/grpc-js': '1' } }),
    'web/proto/shop.proto': proto,
    'web/index.js': "const grpc = require('@grpc/grpc-js');\nconst c = new shop.CartService(addr, creds);\nc.getCart({}, cb);\nconst s = new aws.StorageService(x);\n",
    'web/other.js': "const map = new Map();\nmap.addItem(1);\n",
    'ads/requirements.txt': 'grpcio==1\n',
    'ads/ads.py': 'import grpc\nimport shop_pb2_grpc\nstub = shop_pb2_grpc.CartServiceStub(channel)\nstub.AddItem(\n  x)\n',
  });
  const rel = model.relations.filter((r) => r.protocol === 'gRPC').map((r) => [r.from, r.to, r.labels, r.confidence]);
  const id = (n) => model.components.find((c) => c.id.endsWith(`/${n}`) && c.id.startsWith('app:')).id;
  assert.deepEqual(rel.sort(), [[id('ads'), id('cart'), ['AddItem'], 'confirmed'], [id('web'), id('cart'), ['GetCart'], 'confirmed']].sort());
  const rpcs = (n) => (model.components.find((c) => c.id === id(n)).interfaces || []).map((i) => i.path);
  assert.deepEqual([rpcs('cart'), rpcs('web')], [['AddItem', 'GetCart'], []]);
  assert.match(cli(root, 'query', 'impact', 'protos/shop.proto'), /CartService \(GetCart, AddItem\): served by cart .*called by ads \(AddItem\).*web \(GetCart\)[\s\S]*keep in step: .*web\/proto\/shop\.proto/);
  assert.equal(model.validation.summary.schemaErrors, 0);
});

test('mounted prefixes, schema-checked variables, dropped tables', () => {
  const { model } = run({
    'package.json': JSON.stringify({ name: 'api', dependencies: { express: '4' } }),
    'src/main.ts': "import express from 'express';\nimport routes from './routes';\nconst app = express();\napp.use(routes);\n",
    'src/routes.ts': "import { Router } from 'express';\nimport tags from './tags';\nconst api = Router()\n  .use(tags);\nexport default Router().use('/api', api);\n",
    'src/tags.ts': "import { Router } from 'express';\nconst router = Router();\nrouter.get('/tags', list);\nexport default router;\n",
    'src/env.ts': "const S = z.object({\n  API_URL: z.string(),\n  OTHER: z\n    .string(),\n});\nconst vars = Object.entries(import.meta.env).filter(([key]) => key.startsWith('VITE_'));\nconst COLORS = {\n  RED: 1,\n};\n",
    'db/1.sql': 'CREATE TABLE "Old" (id int);\nCREATE TABLE kept (id int);\nCREATE TABLE again (id int);\n',
    'db/2.sql': 'DROP TABLE "Old";\nDROP TABLE again;\nCREATE TABLE again (id int);\n',
    'db/2.down.sql': 'DROP TABLE kept;\n',
  });
  assert.deepEqual(served(model), ['GET /api/tags']);
  assert.equal(unit(model).interfaces[0].evidence[0].file, 'src/tags.ts');
  assert.deepEqual(unit(model).env.map((v) => v.name), ['VITE_API_URL', 'VITE_OTHER']);
  assert.deepEqual(unit(model).entities.map((e) => e.name), ['again', 'kept']);
});

test('the semantic pass is questioned: absolutes, counts, blank citations, stray steps, large files, find', () => {
  const root = tempProject({
    'package.json': JSON.stringify({ name: 'w' }),
    'src/a.ts': "import { b } from './b';\nexport const LIMIT = 3;\n\n",
    'src/b.ts': 'export const b = 1;\n',
    'src/far.ts': 'export const far = 1;\n',
    'src/big.ts': 'export const x = 1;\n'.repeat(400),
    '.archimaps/analysis.json': JSON.stringify({
      guide: { overview: 'It has 20 screens. It is small.' },
      annotations: { 'app:nope': { responsibilities: 'x' } },
      areas: [{ name: 'Loans', files: ['src/a.ts'], rules: [{ text: 'At most 3 open loans.', evidence: [{ file: 'src/a.ts', line: 2 }] }], cautions: [{ text: 'Every file is a client component.', evidence: [{ file: 'src/a.ts', line: 3 }] }] }],
      useCases: [{ name: 'Borrow', steps: [{ title: 'Ask', evidence: [{ file: 'src/a.ts', line: 1 }] }, { title: 'Decide', evidence: [{ file: 'src/b.ts', line: 1 }] }, { title: 'Stray', evidence: [{ file: 'src/far.ts', line: 1 }] }] }],
    }),
  });
  cli(root, 'run', '--no-render');
  const sealed = cliJson(root, 'seal');
  assert.deepEqual(sealed.toCheck.map((c) => c.text), ['It has 20 screens.', 'Every file is a client component.']);
  assert.deepEqual(sealed.empty.map((e) => e.at), ['src/a.ts:3']);
  const built = JSON.parse(cli(root, 'build', '--no-render'));
  assert.deepEqual(built.largestUnexplainedFiles, ['src/big.ts (401 lines)']);
  assert.deepEqual(built.orphanAnnotations, ['app:nope']);
  const model = readJson(path.join(root, '.archimaps/model.json'));
  assert.deepEqual(model.validation.warnings.filter((w) => /U2/.test(w)).map((w) => w.match(/step \d/)[0]), ['step 3']);
  assert.match(fs.readFileSync(path.join(root, '.archimaps/architecture.md'), 'utf8'), /Large files that nothing above explains.*src\/big\.ts/);
  assert.match(cli(root, 'query', 'find', 'open loans'), /area:loans[\s\S]*rule: At most 3 open loans\. — .*a\.ts:2/);
});

test('Prisma: a write reaches the store, the schema reaches its importers; a fallback secret is a risk and stays hidden', () => {
  const { root, model } = run({
    'package.json': JSON.stringify({ name: 'api', dependencies: { express: '4', '@prisma/client': '6' } }),
    'prisma/schema.prisma': 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\nmodel Tag {\n  id Int @id\n}\n',
    'src/db.ts': "import { PrismaClient } from '@prisma/client';\nexport const db = new PrismaClient();\n",
    'src/tags.ts': "import { Router } from 'express';\nimport { db } from './db';\nconst r = Router();\nr.get('/tags', () => db.tag.findMany());\nexport default r;\n",
    'src/auth.ts': "export const key = process.env.JWT_SECRET || 'super-hidden-1';\nexport const other = process.env.JWT_SECRET || fallback;\nconst hashedPassword = await hash(x);\n",
    'src/ping.ts': "import { Router } from 'express';\nconst r = Router();\nr.get('/ping', pong);\nexport default r;\n",
  });
  assert.match(cli(root, 'query', 'endpoint', unit(model).id, 'GET /tags'), /## Triggers \(1[\s\S]*PostgreSQL/);
  assert.match(cli(root, 'query', 'impact', 'prisma/schema.prisma'), /src\/db\.ts[\s\S]*GET \/tags/);
  assert.doesNotMatch(cli(root, 'query', 'impact', 'src/db.ts'), /\/ping/);
  assert.deepEqual(model.risks.filter((r) => r.rule === 'SEC-SECRET-LITERAL').map((r) => `${r.evidence[0].file}:${r.evidence[0].line}`), ['src/auth.ts:1']);
  assert.doesNotMatch(JSON.stringify(model), /super-hidden-1/);
  assert.match(model.unknowns.find((u) => /PostgreSQL/.test(u.subject)).reason, /DATABASE_URL/);
});

test('variables read through helpers, a path built with +, Skaffold images, and closing an unknown', () => {
  const root = tempProject({
    'web/go.mod': 'module web\n\ngo 1.22\n',
    'web/main.go': 'package main\n\nfunc main() {\n\tmustMapEnv(&svc.cart, "CART_ADDR")\n\tr.HandleFunc("/product/{id}", p).Methods("GET")\n}\n',
    'load/requirements.txt': 'requests==2\n',
    'load/run.py': 'import requests\nclient.get("/product/" + pid)\n',
    'k8s/web.yaml': 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\nspec:\n  template:\n    spec:\n      containers:\n      - name: web\n        image: webimage\n      - name: side\n        image: sidecar\n',
    'skaffold.yaml': 'apiVersion: skaffold/v4beta1\nkind: Config\nmetadata:\n  name: app\nbuild:\n  artifacts:\n  - image: webimage\n    context: web\n',
    'src/x/package.json': JSON.stringify({ name: 'x', dependencies: { pg: '8' } }),
    'src/x/a.js': "const pg = require('pg');\n",
  });
  cli(root, 'run', '--no-render');
  const file = path.join(root, '.archimaps/model.json');
  const model = readJson(file);
  assert.deepEqual(model.components.find((c) => /\/web$/.test(c.id) && c.id.startsWith('app:')).env.map((v) => v.name), ['CART_ADDR']);
  assert.ok(model.relations.some((r) => r.kind === 'runtime-call' && /load->app:.*web$/.test(r.id)));
  const unpinned = model.risks.filter((r) => r.rule === 'OPS-IMAGE-UNPINNED').map((r) => r.detail).join(' ');
  assert.match(unpinned, /sidecar/);
  assert.doesNotMatch(unpinned, /webimage/);
  const subject = model.unknowns.find((u) => /PostgreSQL/.test(u.subject)).subject;
  fs.writeFileSync(path.join(root, '.archimaps/analysis.json'), JSON.stringify({ suppress: [{ id: `unknown: ${subject}`, reason: 'Read the code.' }] }));
  cli(root, 'build', '--no-render');
  assert.ok(!readJson(file).unknowns.some((u) => u.subject === subject));
});

test('Kubernetes: {{ inside a string is YAML; a Helm template is still a template', () => {
  const dep = (name, extra) => `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ${name}\nspec:\n  template:\n    spec:\n      containers:\n        - name: main\n          image: acme/app:1.0\n          args: [${extra}]\n`;
  const dir = tempProject({ 'k8s/collector.yaml': dep('collector', '"{{ .Values }}"'), 'chart/templates/web.yaml': dep('{{ .Release.Name }}', '"x"') });
  cli(dir, 'run', '--no-render');
  const types = readJson(path.join(dir, '.archimaps/cache/inventory.json')).facts.filter((f) => ['k8s-workload', 'helm-template'].includes(f.type)).map((f) => `${f.type} ${f.file}`);
  assert.deepEqual(types.sort(), ['helm-template chart/templates/web.yaml', 'k8s-workload k8s/collector.yaml']);
});
