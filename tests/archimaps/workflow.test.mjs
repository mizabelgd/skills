// Team workflow: CI check (drift + forbid rules), seal canonicalization, stale shape changes,
// the architecture.md overview and text exports.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { copyFixture, cli, cliJson, readJson, CLI } from './helpers.mjs';

const P = 'microservices';
const run = (cwd, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });

test('check: passes on a fresh model, fails on drift and on forbidden relations', () => {
  const root = copyFixture(P);
  cli(root, 'run', '--no-render');
  assert.equal(run(root, 'check').status, 0);

  fs.mkdirSync(path.join(root, 'services/audit'));
  fs.writeFileSync(path.join(root, 'services/audit/requirements.txt'), 'kafka-python==2.0.2\n');
  fs.writeFileSync(path.join(root, 'services/audit/worker.py'), "from kafka import KafkaConsumer\nconsumer = KafkaConsumer('order.created')\n");
  const drift = run(root, 'check', '--json');
  assert.equal(drift.status, 1);
  assert.ok(JSON.parse(drift.stdout).drift.added.components.includes(`app:${P}/services/audit`));
  assert.ok(!fs.readFileSync(path.join(root, '.archimaps/model.json'), 'utf8').includes('services/audit'), 'check never writes the model');

  fs.writeFileSync(path.join(root, '.archimaps/config.json'), JSON.stringify({
    forbid: [
      { name: 'UI never reaches stores', from: { kind: 'frontend' }, to: { kind: ['database', 'cache'] } },
      { name: 'Nobody calls orders over HTTP but the gateway', from: { name: 'notifications' }, to: { name: 'orders' } },
    ],
  }));
  const rules = run(root, 'check', '--rules-only', '--json');
  assert.equal(rules.status, 1);
  const v = JSON.parse(rules.stdout).rules.violations;
  assert.deepEqual(v.map((x) => x.rule), ['Nobody calls orders over HTTP but the gateway']);
  assert.equal(cliJson(root, 'build', '--no-render').ruleViolations, 1);
});

test('seal: fills snippets, relocates near misses, reports what it cannot match', () => {
  const root = copyFixture(P);
  cli(root, 'run', '--no-render');
  fs.writeFileSync(path.join(root, '.archimaps/analysis.json'), JSON.stringify({
    analysisVersion: 1,
    annotations: {
      [`app:${P}/services/orders`]: { responsibilities: 'Owns orders.', evidence: [{ file: 'services/orders/src/events/publisher.js', line: 9 }] },
      [`app:${P}/web`]: { responsibilities: 'Storefront.', evidence: [{ file: 'web/src/api.js', line: 2, snippet: 'const res = await fetch(`${API_URL}/api/orders`);' }] },
      [`app:${P}/services/notifications`]: { responsibilities: 'Notifies.', evidence: [{ file: 'services/notifications/main.go', line: 3, snippet: 'no such line in this file' }] },
      [`app:${P}/services/payments`]: { responsibilities: 'Charges cards.' },
    },
  }));
  const report = cliJson(root, 'seal');
  assert.equal(report.filled.length, 1);
  assert.equal(report.relocated.length, 1);
  assert.equal(report.unmatched.length, 1);
  const sealed = readJson(path.join(root, '.archimaps/analysis.json'));
  assert.ok(sealed.annotations[`app:${P}/services/orders`].evidence[0].snippet.length > 0, 'snippet written back');
  assert.equal(sealed.annotations[`app:${P}/web`].evidence[0].line, 4);
  assert.ok(sealed.basedOnUnits[`app:${P}/services/orders`].files > 0);

  const summary = cliJson(root, 'build', '--no-render');
  assert.equal(summary.validation.warnings, 1, 'responsibilities without evidence are flagged');

  // a new file in a unit makes its annotation stale even though no cited file changed
  fs.writeFileSync(path.join(root, 'services/orders/src/extra.js'), 'export const x = 1;\n');
  cli(root, 'run', '--no-render');
  const stale = cliJson(root, 'stale');
  assert.deepEqual(stale.reshapedUnits.map((u) => u.id), [`app:${P}/services/orders`]);
  assert.deepEqual(stale.unevidencedAnnotations, [`app:${P}/services/payments`]);
  assert.equal(stale.needsAnalyst, true);
});

test('build writes a compact, deterministic architecture.md', () => {
  const root = copyFixture(P);
  cli(root, 'run', '--no-render');
  const md = fs.readFileSync(path.join(root, '.archimaps/architecture.md'), 'utf8');
  assert.match(md, /^# Microservices: architecture overview/);
  assert.match(md, /## Runtime communication\n- /);
  assert.match(md, /\*\*orders\*\* → .*orders-db \[PostgreSQL/);
  assert.ok(md.length < 6000, `${md.length} chars`);
  cli(root, 'build', '--no-render');
  assert.equal(fs.readFileSync(path.join(root, '.archimaps/architecture.md'), 'utf8'), md, 'no timestamps: rebuilds are byte-identical');
});

test('export: Mermaid per perspective and Structurizr DSL', () => {
  const root = copyFixture(P);
  cli(root, 'run', '--no-render');
  const sys = cli(root, 'export', '--format', 'mermaid');
  assert.match(sys, /^%% .*\nflowchart LR\n/);
  assert.match(sys, /\[\("orders-db"\)\]/, 'databases are cylinders');
  assert.match(sys, /-->\|"HTTP"\|/);
  assert.match(cli(root, 'export', '--format', 'mermaid', '--view', 'infra'), /subgraph .*Docker Compose/);
  assert.match(cli(root, 'export', '--format', 'mermaid', '--view', 'service'), /flowchart TB/);
  const dsl = cli(root, 'export', '--format', 'structurizr');
  assert.match(dsl, /^workspace \{/);
  assert.match(dsl, /softwareSystem "Stripe API"/);
  assert.match(dsl, /-> c\d+ "Calls" "PostgreSQL"/);
  assert.equal(dsl.split('{').length, dsl.split('}').length, 'balanced braces');
  cli(root, 'export', '--format', 'mermaid', '--file', 'docs/arch.mmd');
  assert.ok(fs.existsSync(path.join(root, 'docs/arch.mmd')));
});

test('--out does not move the default scan root, and deprecated commands still work', () => {
  const root = copyFixture(P);
  const out = path.join(path.dirname(root), 'elsewhere', '.archimaps');
  const s = cliJson(root, 'run', '--out', out, '--no-render');
  assert.ok(s.components.service >= 3);
  const r = run(root, 'render');
  assert.equal(r.status, 1, 'no model in the default out dir');
  cli(root, 'run', '--no-render');
  const ok = run(root, 'render');
  assert.equal(ok.status, 0);
  assert.match(ok.stderr, /deprecated/);
});
