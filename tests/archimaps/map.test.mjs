// The map: code context around evidence, endpoint questions, and the graph core shared with the CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { copyFixture, cli, cliJson, tempProject, readJson, SKILL, LIB } from './helpers.mjs';

const { codeContextFor, renderHtml } = await import(path.join(LIB, 'render.mjs'));
const P = 'microservices';
const fixture = () => {
  const root = copyFixture(P);
  cli(root, 'run');
  return root;
};
const embedded = (html, id) => JSON.parse(html.match(new RegExp(`<script type="application/json" id="${id}">([\\s\\S]*?)</script>`))[1]);

test('map: embeds redacted code around evidence, and the shared graph core', () => {
  const root = fixture();
  const html = fs.readFileSync(path.join(root, '.archimaps/index.html'), 'utf8');
  const src = embedded(html, 'archimaps-source');
  const nginx = src[`${P}/gateway/nginx.conf:6`];
  assert.ok(nginx, Object.keys(src).slice(0, 8).join(', '));
  assert.ok(nginx.lines.some((l) => l.includes('proxy_pass http://orders:3000')));
  assert.ok(nginx.start <= 6 && nginx.start + nginx.lines.length > 6);
  // docker-compose.yml holds `postgres://orders:orderspw@…` and `POSTGRES_PASSWORD: orderspw`
  assert.ok(Object.keys(src).some((k) => k.startsWith(`${P}/docker-compose.yml:`)));
  assert.ok(!html.includes('orderspw'), 'a credential reached the map');
  assert.ok(html.includes('root.ArchimapsGraph'), 'graph.js is inlined');
  assert.ok(!/\/\*@@[A-Z]+@@\*\/|@@(DATA|SOURCE|TITLE|GENERATED|MODEL_HASH)@@/.test(html.replace(/<script type="application\/json"[\s\S]*?<\/script>/g, '')), 'a template placeholder was left in');
  assert.deepEqual(embedded(html, 'archimaps-data').project.name, readJson(path.join(root, '.archimaps/model.json')).project.name);
});

test('code context: only matching lines inside the root; never secret files; can be turned off', () => {
  const dir = tempProject({
    'app.js': ['const a = 1;', 'const KEY = "sk_live_abcdefghijklmnop";', 'fetch(process.env.ORDERS_URL + "/api/orders");', 'module.exports = a;'].join('\n'),
    '.env': 'ORDERS_URL=http://orders:3000\nAPI_TOKEN=supersecretvalue\n',
    'moved.js': 'console.log("something else");\n',
    'template.js': 'const t = "@@DATA@@";\n',
  });
  const ev = (file, line, snippet) => ({ root: 'r', file, line, snippet });
  const model = {
    project: { name: 'x', roots: [{ id: 'r', path: '.' }] },
    components: [{ id: 'app:r/.', kind: 'service', name: 'x', confidence: 'confirmed', evidence: [ev('template.js', 1, 'const t')] }],
    relations: [
      { id: 'a', kind: 'runtime-call', from: 'app:r/.', to: 'b', confidence: 'confirmed', evidence: [ev('app.js', 3, 'fetch(process.env.ORDERS_URL'), ev('.env', 1, 'ORDERS_URL=http://orders:3000'), ev('moved.js', 1, 'fetch(')] },
      { id: 'c', kind: 'runtime-call', from: 'app:r/.', to: 'b', confidence: 'confirmed', evidence: [ev('../outside.js', 1, '')] },
    ],
    flows: [],
  };
  const ctx = codeContextFor(model, dir);
  assert.deepEqual(Object.keys(ctx).sort(), ['r/app.js:3', 'r/template.js:1']);
  assert.equal(ctx['r/app.js:3'].start, 1);
  assert.ok(ctx['r/app.js:3'].lines.join('\n').includes('***'), 'a neighbouring secret was not redacted');
  assert.ok(!JSON.stringify(ctx).includes('sk_live_abcdefghijklmnop'));
  assert.deepEqual(codeContextFor(model, dir, 0), {});
  // project code that contains a template placeholder must not swallow the model
  const html = renderHtml(model, { baseDir: dir });
  assert.equal(embedded(html, 'archimaps-data').project.name, 'x');
  assert.equal(embedded(html, 'archimaps-source')['r/template.js:1'].lines[0], 'const t = "@@DATA@@";');
});

test('endpoint: callers matched by request path, through the gateway; effects from the handler module', () => {
  const root = fixture();
  const list = cliJson(root, 'query', 'endpoint', 'orders', '--full');
  assert.deepEqual(list.endpoints.map((i) => `${i.method} ${i.path}`), ['GET /api/orders', 'POST /api/orders', 'GET /api/orders/:id']);

  const one = cliJson(root, 'query', 'endpoint', 'orders', 'GET /api/orders/42', '--full');
  const callers = one.callers.map((c) => `${c.caller.name}:${c.match}${c.via ? ':via ' + c.via.name : ''}`);
  assert.ok(callers.includes('notifications:exact'), callers.join(', '));
  assert.ok(callers.includes('gateway:prefix'), callers.join(', '));
  assert.equal(one.handler.file, 'services/orders/src/routes/orders.js');
  const effects = one.effects.map((e) => `${e.target.name}:${e.basis}`);
  assert.ok(effects.includes('orders-db:imports'), effects.join(', '));
  // negative: only the POST handler of the same file uses the publisher
  assert.ok(!effects.some((e) => e.startsWith('order.created')), effects.join(', '));

  // negative: notifications calls /api/orders/:id, which is neither /api/orders nor a prefix of it
  const list2 = cliJson(root, 'query', 'endpoint', 'orders', 'POST /api/orders', '--full');
  assert.ok(!list2.callers.some((c) => c.caller.name === 'notifications'), list2.callers.map((c) => c.caller.name).join(', '));
  assert.ok(list2.callers.some((c) => c.caller.name === 'web' && c.via?.name === 'gateway'));
  assert.ok(list2.effects.some((e) => e.target.name === 'order.created' && e.basis === 'imports'));
  // negative: web only calls /api/orders, so it never reaches a payments endpoint through the gateway
  const pay = cliJson(root, 'query', 'endpoint', 'payments', '/api/payments/{payment_id}', '--full');
  assert.ok(!pay.callers.some((c) => c.caller.name === 'web'), pay.callers.map((c) => c.caller.name).join(', '));
  assert.ok(pay.callers.some((c) => c.caller.name === 'gateway'));

  assert.match(cli(root, 'query', 'endpoint', 'orders', 'POST /api/orders'), /inferred: from file locations and imports/);
  assert.throws(() => cli(root, 'query', 'endpoint', 'orders', 'DELETE /api/orders'), /has no endpoint/);
});

test('graph core: the map and the CLI run the same file', () => {
  const query = fs.readFileSync(path.join(LIB, 'query.mjs'), 'utf8');
  const render = fs.readFileSync(path.join(LIB, 'render.mjs'), 'utf8');
  assert.match(query, /assets\/viewer\/graph\.js/);
  assert.match(render, /viewer\/graph\.js/);
  assert.ok(fs.existsSync(path.join(SKILL, 'assets/viewer/graph.js')));
});

test('open: --flow and --editor go into the map URL; an unknown editor is refused', () => {
  const root = fixture();
  const res = cliJson(root, 'open', '--no-open', '--view', 'dataflow', '--flow', 'flow:x', '--editor', 'cursor');
  assert.match(res.url, /#view=dataflow&flow=flow%3Ax&editor=cursor$/);
  assert.throws(() => cli(root, 'open', '--no-open', '--editor', 'notepad'), /Unknown editor/);
});
