// Architecture Analyzer: components, relations, confidence — and what must NOT be inferred.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { copyFixture, tempProject, LIB } from './helpers.mjs';

const { scan } = await import(path.join(LIB, 'scanner.mjs'));
const { analyze } = await import(path.join(LIB, 'analyzer.mjs'));
const { stableStringify } = await import(path.join(LIB, 'util.mjs'));

function model(name) {
  const root = typeof name === 'string' && !name.startsWith('/') ? copyFixture(name) : name;
  return { root, m: analyze(scan([root], { baseDir: root })) };
}
const rel = (m, kind, from, to) => m.relations.find((r) => r.kind === kind && r.from === from && r.to === to);
const between = (m, a, b) => m.relations.filter((r) => (r.from === a && r.to === b) || (r.from === b && r.to === a));

test('microservices: units are classified from their dependencies', () => {
  const { m } = model('microservices');
  const kinds = Object.fromEntries(m.components.filter((c) => c.id.startsWith('app:')).map((c) => [c.name, c.kind]));
  assert.deepEqual(kinds, { shared: 'library', notifications: 'service', orders: 'service', payments: 'service', web: 'frontend' });
  assert.ok(!m.components.some((c) => c.id === 'app:microservices/.'), 'workspace root is not a component');
  const orders = m.components.find((c) => c.id === 'app:microservices/services/orders');
  assert.deepEqual(orders.interfaces.map((i) => `${i.method} ${i.path}`), ['GET /api/orders', 'POST /api/orders', 'GET /api/orders/:id']);
});

test('microservices: runtime relations are confirmed by code + config', () => {
  const { m } = model('microservices');
  const P = 'microservices';
  const expectConfirmed = [
    ['runtime-call', `app:${P}/services/orders`, `database:${P}/compose/orders-db`],
    ['runtime-call', `app:${P}/services/payments`, `cache:${P}/compose/cache`],
    ['runtime-call', `app:${P}/services/payments`, 'ext:stripe'],
    ['runtime-call', `app:${P}/services/notifications`, `app:${P}/services/orders`],
    ['runtime-call', `app:${P}/web`, `gateway:${P}/compose/gateway`],
    ['runtime-call', `gateway:${P}/compose/gateway`, `app:${P}/services/orders`],
    ['runtime-call', `gateway:${P}/compose/gateway`, `app:${P}/services/payments`],
    ['async-message', `app:${P}/services/orders`, `topic:${P}/kafka/order.created`],
    ['async-message', `topic:${P}/kafka/order.created`, `app:${P}/services/payments`],
    ['async-message', `app:${P}/services/payments`, `topic:${P}/kafka/payment.completed`],
    ['async-message', `topic:${P}/kafka/payment.completed`, `app:${P}/services/notifications`],
  ];
  for (const [k, f, t] of expectConfirmed) {
    const r = rel(m, k, f, t);
    assert.ok(r, `missing ${k} ${f} -> ${t}`);
    assert.equal(r.confidence, 'confirmed', `${r.id} should be confirmed`);
    assert.ok(r.evidence.length >= 1);
  }
  const topic = m.components.find((c) => c.id === `topic:${P}/kafka/order.created`);
  assert.equal(topic.parent, `queue:${P}/compose/kafka`);
  assert.equal(m.flows.length, 2);
  assert.equal(m.unknowns.length, 0);
});

test('microservices: no invented relations (negative)', () => {
  const { m } = model('microservices');
  const P = 'microservices';
  const orders = `app:${P}/services/orders`, payments = `app:${P}/services/payments`, shared = `app:${P}/packages/shared`;
  assert.equal(between(m, orders, payments).length, 0, 'orders and payments only talk through Kafka — sibling folders prove nothing');
  const sharedRels = m.relations.filter((r) => r.from === shared || r.to === shared);
  assert.ok(sharedRels.length > 0);
  assert.ok(sharedRels.every((r) => r.kind === 'code-dependency'), 'a shared library import is a code dependency, not runtime communication');
  assert.equal(between(m, `app:${P}/web`, orders).filter((r) => r.kind === 'runtime-call').length, 0, 'web reaches orders only through the gateway');
  assert.ok(!m.components.some((c) => c.kind === 'database' && c.id.includes('payments')), 'payments has no database');
});

test('monolith: inferred link carries a rationale; comments and docs add nothing', () => {
  const { m } = model('monolith');
  const api = 'app:monolith/.', client = 'app:monolith/client', db = 'database:monolith/compose/db';
  assert.equal(rel(m, 'runtime-call', api, db).confidence, 'confirmed');
  const fe = rel(m, 'runtime-call', client, api);
  assert.equal(fe.confidence, 'inferred');
  assert.match(fe.rationale, /Relative URL "\/api\/books" matches route GET \/api\/books/);
  assert.ok(!m.components.some((c) => ['cache', 'queue', 'topic'].includes(c.kind)), 'no Redis/Kafka from comments or docs');
  const mods = m.components.filter((c) => c.kind === 'module').map((c) => `${c.name}:${c.layer}`).sort();
  assert.deepEqual(mods, ['db:infrastructure', 'legacy:undefined', 'routes:interface', 'services:domain']);
  assert.ok(rel(m, 'code-dependency', 'mod:monolith/src/routes', 'mod:monolith/src/services'));
});

test('infra: orchestration and IaC become infrastructure components', () => {
  const { m } = model('infra');
  const byId = (id) => m.components.find((c) => c.id === id);
  assert.equal(byId('wl:infra/k8s/shop/api').kind, 'container');
  assert.equal(byId('wl:infra/k8s/shop/cache').kind, 'cache');
  assert.equal(byId('wl:infra/k8s/shop/nightly-report').kind, 'job');
  assert.equal(byId('tf:infra/aws_db_instance.orders').kind, 'database');
  assert.ok(byId('tf:infra/aws_db_instance.orders').tech.includes('PostgreSQL'));
  assert.equal(byId('tf:infra/aws_eks_cluster.main').kind, 'cluster');
  assert.equal(byId('database:infra/helm/api/postgresql').kind, 'database');
  assert.equal(rel(m, 'runtime-call', 'gw:infra/k8s/shop/public', 'wl:infra/k8s/shop/api').confidence, 'confirmed');
  assert.equal(rel(m, 'config', 'wl:infra/k8s/shop/api', 'wl:infra/k8s/shop/cache').confidence, 'confirmed');
  assert.equal(rel(m, 'async-message', 'tf:infra/aws_sqs_queue.image_jobs', 'fn:infra/image-resizer/resize').confidence, 'confirmed');
  const s3 = rel(m, 'runtime-call', 'app:infra/functions/resize', 'tf:infra/aws_s3_bucket.assets');
  assert.equal(s3.confidence, 'inferred');
  assert.match(s3.rationale, /only S3 resource/);
  assert.ok(!m.components.some((c) => c.id.includes('aws_iam_role')), 'IAM roles are not architecture components');
});

test('unresolvable targets become unverified components plus unknowns', () => {
  const dir = tempProject({
    'package.json': JSON.stringify({ name: 'lonely', dependencies: { express: '4', pg: '8', kafkajs: '2' } }),
    'src/index.js': "import express from 'express';\nconst app = express();\napp.get('/x', (q, r) => r.send('ok'));\n",
    'src/db.js': "import pg from 'pg';\nexport const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });\n",
    'src/bus.js': "import { Kafka } from 'kafkajs';\nconst producer = new Kafka({ brokers: [] }).producer();\nexport const send = (m) => producer.send({ topic: process.env.EVENTS_TOPIC, messages: [m] });\n",
    'src/client.js': "export const get = () => fetch(process.env.BILLING_URL + '/invoices');\n",
  });
  const { m } = model(dir);
  const pg = m.components.find((c) => c.id.startsWith('unresolved:') && c.tech.includes('PostgreSQL'));
  assert.equal(pg.confidence, 'unverified');
  const billing = m.components.find((c) => c.name.startsWith('$BILLING_URL'));
  assert.equal(billing.confidence, 'unverified');
  const topic = m.components.find((c) => c.name.startsWith('$EVENTS_TOPIC'));
  assert.equal(topic.confidence, 'unverified');
  assert.ok(m.unknowns.length >= 3);
  assert.ok(m.relations.filter((r) => r.kind !== 'code-dependency').every((r) => r.confidence === 'unverified'));
});

test('analysis is deterministic (stable ids and ordering)', () => {
  const root = copyFixture('microservices');
  const a = stableStringify(analyze(scan([root], { baseDir: root })));
  const b = stableStringify(analyze(scan([root], { baseDir: root })));
  assert.equal(a, b);
});

test('multi-root projects link repositories only through explicit evidence', () => {
  const dir = tempProject({
    'api/package.json': JSON.stringify({ name: 'api', dependencies: { express: '4' } }),
    'api/src/server.js': "import express from 'express';\nconst app = express();\napp.get('/v1/items', (q, r) => r.json([]));\n",
    'api/docker-compose.yml': 'services:\n  api:\n    build: .\n',
    'worker/package.json': JSON.stringify({ name: 'worker', dependencies: { axios: '1' } }),
    'worker/src/job.js': "import axios from 'axios';\nexport const run = () => axios.get('http://api:3000/v1/items');\n",
    'other/package.json': JSON.stringify({ name: 'other', dependencies: { express: '4' } }),
    'other/src/server.js': "import express from 'express';\nexpress().get('/v1/items', () => {});\n",
  });
  const inv = scan([path.join(dir, 'api'), path.join(dir, 'worker'), path.join(dir, 'other')], { baseDir: dir });
  const m = analyze(inv);
  assert.ok(m.components.some((c) => c.id === 'repo:api') && m.components.some((c) => c.id === 'repo:worker'));
  const call = rel(m, 'runtime-call', 'app:worker/.', 'app:api/.');
  assert.ok(call, 'host "api" is declared by the api repo compose file');
  assert.equal(call.confidence, 'confirmed');
  assert.equal(m.relations.filter((r) => r.to === 'app:other/.' || r.from === 'app:other/.').length, 0, 'same route in another repo is not a link');
});

test('entities are listed on their unit and on its only database', () => {
  const dir = tempProject({
    'package.json': JSON.stringify({ name: 'shop', dependencies: { express: '4', pg: '8' } }),
    'docker-compose.yml': 'services:\n  api:\n    build: .\n    environment:\n      DATABASE_URL: postgres://u@db:5432/shop\n  db:\n    image: postgres:16\n',
    'src/server.js': "import express from 'express';\nimport pg from 'pg';\nconst pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });\nexpress().get('/x', () => {});\n",
    'migrations/001.sql': 'CREATE TABLE orders (id int);\nCREATE TABLE customers (id int);\n',
  });
  const { m } = model(dir);
  const unit = m.components.find((c) => c.id.startsWith('app:'));
  assert.deepEqual(unit.entities.map((e) => e.name), ['customers', 'orders']);
  const db = m.components.find((c) => c.kind === 'database');
  assert.deepEqual(db.entities.map((e) => e.name), ['customers', 'orders']);
  assert.match(db.properties.entitiesSource, /^inferred: /);
});

test('Nx projectType library is a library even when nothing imports it', () => {
  const dir = tempProject({
    'libs/ui/project.json': JSON.stringify({ name: 'ui', projectType: 'library', sourceRoot: 'libs/ui/src' }),
    'libs/ui/src/index.ts': 'export const a = 1;\n',
    'libs/ui/src/b.ts': 'export const b = 2;\n',
  });
  const { m } = model(dir);
  assert.equal(m.components.find((c) => c.id.startsWith('app:') && c.name === 'ui').kind, 'library');
});
