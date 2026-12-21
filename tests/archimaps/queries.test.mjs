// Queries: route-checked paths, file ownership, change impact, compact output, staleness warning.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { copyFixture, cli, cliJson, CLI, LIB } from './helpers.mjs';

const { routesOf, routePrefix } = await import(path.join(LIB, 'query.mjs'));
const P = 'microservices';
const fixture = () => {
  const root = copyFixture(P);
  cli(root, 'run', '--no-render');
  return root;
};

test('path: a request is never continued on a gateway route it does not match (negative)', () => {
  const root = fixture();
  // web only calls /api/orders; the gateway's /api/payments route must not carry it to payments
  const p = cliJson(root, 'query', 'path', 'web', 'payments');
  const hops = p.relations.map((r) => `${r.from}->${r.to}`);
  assert.ok(!hops.includes(`gateway:${P}/compose/gateway->app:${P}/services/payments`), hops.join(' | '));
  assert.deepEqual(p.relations.map((r) => r.to), [`gateway:${P}/compose/gateway`, `app:${P}/services/orders`, `topic:${P}/kafka/order.created`, `app:${P}/services/payments`]);
  const direct = cliJson(root, 'query', 'path', 'web', 'orders');
  assert.equal(direct.relations.length, 2);
  assert.equal(direct.routeChecked, true);
  assert.equal(direct.confidence, 'confirmed');
  assert.match(cli(root, 'query', 'path', 'web', 'orders'), /reachability/);
  assert.equal(cliJson(root, 'query', 'path', 'payments', 'web').relations, null);
});

test('route helpers: labels become segment lists; parameters match anything', () => {
  const r = { kind: 'runtime-call', protocol: 'HTTP', labels: ['VITE_API_URL /api/orders', '/api/orders/:id'] };
  assert.deepEqual(routesOf(r), [['api', 'orders'], ['api', 'orders', ':p']]);
  assert.equal(routesOf({ kind: 'runtime-call', protocol: 'PostgreSQL', labels: ['/x'] }), null);
  assert.ok(routePrefix(['api', 'orders'], ['api', 'orders', ':p']));
  assert.ok(routePrefix([], ['anything']), 'location / forwards everything');
  assert.ok(!routePrefix(['api', 'payments'], ['api', 'orders']));
  assert.ok(!routePrefix(['api', 'orders', 'x'], ['api', 'orders']));
});

test('where: a file maps to its module, unit and the items citing it', () => {
  const root = fixture();
  const w = cliJson(root, 'query', 'where', 'services/orders/src/routes/orders.js');
  assert.equal(w.owner.id, `mod:${P}/services/orders/src/routes`);
  assert.equal(w.unit.id, `app:${P}/services/orders`);
  const compose = cliJson(root, 'query', 'where', 'docker-compose.yml');
  assert.equal(compose.owner, null);
  assert.ok(compose.citedBy.components.includes(`database:${P}/compose/orders-db`));
});

test('impact: changed files → owning units → runtime dependents and touched flows', () => {
  const root = fixture();
  const res = cliJson(root, 'query', 'impact', 'services/orders/src/routes/orders.js');
  assert.deepEqual(res.changed.map((c) => c.id), [`app:${P}/services/orders`]);
  const affected = res.affected.map((a) => a.component.name).sort();
  assert.deepEqual(affected, ['gateway', 'notifications', 'order.created', 'payments', 'web']);
  assert.ok(res.flows.some((f) => f.id === `flow:event/topic:${P}/kafka/order.created`));
  assert.ok(!affected.includes('shared'), 'a library the unit imports is not affected by the unit changing');

  // default: uncommitted changes from git
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  if (git('--version').status !== 0) return;
  git('init', '-q');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base');
  fs.appendFileSync(path.join(root, 'services/payments/app/main.py'), '\n# change\n');
  const fromGit = cliJson(root, 'query', 'impact');
  assert.deepEqual(fromGit.changed.map((c) => c.id), [`app:${P}/services/payments`]);
});

test('validation and unknowns have their own queries; compact JSON is much smaller than --full', () => {
  const root = fixture();
  assert.match(cli(root, 'query', 'validation'), /^Validation: /);
  assert.match(cli(root, 'query', 'unknowns'), /No unknowns recorded|: /);
  const compact = cli(root, 'query', 'show', 'orders', '--json');
  const full = cli(root, 'query', 'show', 'orders', '--json', '--full');
  assert.ok(compact.length * 2 < full.length, `${compact.length} vs ${full.length}`);
  const only = cliJson(root, 'query', 'find', 'orders', '--fields', 'id,kind');
  assert.ok(only.every((c) => Object.keys(c).sort().join() === 'id,kind'));
});

test('queries warn on stderr when cited files changed since the build', () => {
  const root = fixture();
  fs.appendFileSync(path.join(root, 'services/orders/src/routes/orders.js'), '\n// edited\n');
  const r = spawnSync(process.execPath, [CLI, 'query', 'summary'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /changed since the model was built/);
  const quiet = spawnSync(process.execPath, [CLI, 'query', 'summary', '--no-stale-check'], { cwd: root, encoding: 'utf8' });
  assert.equal(quiet.stderr, '');
});
