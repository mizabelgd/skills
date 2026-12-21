// End-to-end through the CLI: run → overlay → build → query → update.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { copyFixture, cli, cliJson, readJson, SKILL } from './helpers.mjs';

const P = 'microservices';

test('run produces a validated model and a self-contained offline map', () => {
  const root = copyFixture(P);
  const summary = cliJson(root, 'run');
  assert.equal(summary.validation.schemaErrors, 0);
  assert.equal(summary.changelog, 'first run');
  const html = fs.readFileSync(path.join(root, '.archimaps/index.html'), 'utf8');
  assert.doesNotMatch(html, /<(script|link|img)[^>]+(src|href)=["']https?:/i, 'no network resources');
  assert.match(html, /"schemaVersion":"1\.0"/);
  assert.doesNotMatch(html, /@@(DATA|APP|CSS|VENDOR|ICONS|FONTS)@@/, 'all placeholders filled');
  assert.ok(fs.existsSync(path.join(root, '.archimaps/.gitignore')));
  // model.json is deterministic across runs
  const a = fs.readFileSync(path.join(root, '.archimaps/model.json'), 'utf8');
  cli(root, 'run');
  const b = readJson(path.join(root, '.archimaps/model.json'));
  delete b.changelog;
  const a2 = JSON.parse(a);
  delete a2.changelog;
  assert.deepEqual(b, a2);
});

test('queries answer from the model', () => {
  const root = copyFixture(P);
  cli(root, 'run', '--no-render');
  // default kinds are runtime-call + async-message; async follows the data, so orders' consumers come through its topic
  const dependents = cliJson(root, 'query', 'dependents', 'orders');
  assert.deepEqual(dependents.items.map((i) => i.otherTop.name).sort(), ['gateway', 'notifications', 'order.created']);
  const deep = cliJson(root, 'query', 'dependents', 'orders', '--depth', '2');
  assert.ok(deep.neighbours.some((n) => n.component.name === 'payments' && n.via.name === 'order.created'), 'depth-2 entries name the hop');
  assert.ok(!dependents.items.some((i) => i.relation.kind === 'deployment'), 'deployment relations are not dependents by default');
  assert.ok(cliJson(root, 'query', 'dependents', 'orders', '--kind', 'all').items.some((i) => i.relation.kind === 'deployment'));
  const comm = cli(root, 'query', 'communication');
  assert.match(comm, /orders \[service\] → order\.created \[topic\]: async-message Kafka/);
  assert.match(cli(root, 'query', 'show', 'payments'), /Interfaces: GET \/api\/payments\/\{payment_id\}/);
  assert.throws(() => cli(root, 'query', 'show', 'nonexistent-thing'), /No component matches/);
});

test('analyst overlay and human declarations are merged, validated and tracked', () => {
  const root = copyFixture(P);
  cli(root, 'run', '--no-render');
  const overlay = {
    analysisVersion: 1,
    project: { description: 'Test shop' },
    annotations: { [`app:${P}/services/orders`]: { responsibilities: 'Owns orders.', evidence: [{ file: 'services/orders/src/routes/orders.js', line: 14, snippet: "router.post('/orders', async (req, res) => {" }] } },
    components: [{ id: 'ext:fraud', name: 'Fraud API', kind: 'external-api', confidence: 'confirmed', evidence: [{ file: 'services/payments/app/fraud.py', line: 1, snippet: 'nope' }] }],
    flows: [{ id: 'flow:checkout', name: 'Checkout', steps: [`async-message:app:${P}/services/orders->topic:${P}/kafka/order.created`, `async-message:topic:${P}/kafka/order.created->app:${P}/services/payments`], confidence: 'confirmed' }],
    suppress: [{ id: `ci:${P}/.github/workflows/deploy.yml`, reason: 'test suppression' }],
  };
  fs.writeFileSync(path.join(root, '.archimaps/analysis.json'), JSON.stringify(overlay));
  fs.writeFileSync(path.join(root, '.archimaps/config.json'), JSON.stringify({ declare: { components: [{ id: 'ext:datadog', name: 'Datadog', kind: 'external-api' }] } }));
  cli(root, 'seal');
  const summary = cliJson(root, 'build', '--no-render');
  assert.equal(summary.analystOverlay, true);
  const m = readJson(path.join(root, '.archimaps/model.json'));
  assert.equal(m.project.description, 'Test shop');
  assert.equal(m.components.find((c) => c.id === `app:${P}/services/orders`).responsibilities, 'Owns orders.');
  assert.ok(m.validation.rejected.some((r) => r.id === 'ext:fraud'), 'analyst item without real evidence is rejected');
  assert.equal(m.components.find((c) => c.id === 'ext:datadog').confidence, 'declared');
  assert.ok(m.validation.suppressed.some((s) => s.id === `ci:${P}/.github/workflows/deploy.yml`));
  assert.ok(m.flows.some((f) => f.id === 'flow:checkout' && f.confidence === 'confirmed'));

  // change a file cited by the overlay -> stale
  const f = path.join(root, 'services/orders/src/routes/orders.js');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace("router.post('/orders'", "router.post('/orders/create'"));
  const stale = cliJson(root, 'stale');
  assert.ok(stale.changedFiles.some((x) => x.file === `${P}/services/orders/src/routes/orders.js`));
  assert.ok(stale.needsAnalyst);
});

test('update: changelog reports a new service and its connections', () => {
  const root = copyFixture(P);
  cli(root, 'run', '--no-render');
  fs.mkdirSync(path.join(root, 'services/audit'), { recursive: true });
  fs.writeFileSync(path.join(root, 'services/audit/requirements.txt'), 'kafka-python==2.0.2\n');
  fs.writeFileSync(path.join(root, 'services/audit/worker.py'), "from kafka import KafkaConsumer\n\nconsumer = KafkaConsumer('order.created')\n");
  const summary = cliJson(root, 'run', '--no-render');
  const m = readJson(path.join(root, '.archimaps/model.json'));
  assert.ok(m.changelog.added.components.includes(`app:${P}/services/audit`));
  assert.ok(m.changelog.added.relations.includes(`async-message:topic:${P}/kafka/order.created->app:${P}/services/audit`));
  assert.match(summary.changelog, /added/);
});

test('viewer sources are syntactically valid and self-contained', () => {
  const dir = path.join(SKILL, 'assets/viewer');
  for (const f of ['viewer.js', 'icons.js']) assert.doesNotThrow(() => new Function(fs.readFileSync(path.join(dir, f), 'utf8')), f);
  const tpl = fs.readFileSync(path.join(dir, 'template.html'), 'utf8');
  for (const ph of ['@@DATA@@', '/*@@APP@@*/', '/*@@VENDOR@@*/', '/*@@CSS@@*/', '/*@@FONTS@@*/', '/*@@ICONS@@*/']) assert.ok(tpl.includes(ph), ph);
});
