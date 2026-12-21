// Freshness: `status` (are the model, map and overview up to date?), git provenance recorded in model.json, and the model
// fingerprint embedded in index.html.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { copyFixture, cli, readJson, CLI } from './helpers.mjs';

const P = 'microservices';
const run = (cwd, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
const status = (cwd) => {
  const r = run(cwd, 'status', '--json');
  return { code: r.status, ...JSON.parse(r.stdout) };
};
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};
const hasGit = spawnSync('git', ['--version']).status === 0;

function addAuditService(root) {
  fs.mkdirSync(path.join(root, 'services/audit'));
  fs.writeFileSync(path.join(root, 'services/audit/requirements.txt'), 'kafka-python==2.0.2\n');
  fs.writeFileSync(path.join(root, 'services/audit/worker.py'), "from kafka import KafkaConsumer\nconsumer = KafkaConsumer('order.created')\n");
}

test('status: current after run, outdated (exit 1) when the code drifts', () => {
  const root = copyFixture(P);
  cli(root, 'run');
  const ok = status(root);
  assert.equal(ok.code, 0);
  assert.equal(ok.state, 'current');
  assert.deepEqual(ok.outputs, { map: 'current', overview: 'current' });
  assert.equal(ok.analyst.state, 'not-run');
  assert.deepEqual(ok.source, [], 'outside git there is no provenance');
  assert.match(run(root, 'status').stdout, /✔ Up to date/);

  addAuditService(root);
  const bad = status(root);
  assert.equal(bad.code, 1);
  assert.equal(bad.state, 'outdated');
  assert.ok(bad.drift.added.components.includes(`app:${P}/services/audit`));
  assert.ok(!fs.readFileSync(path.join(root, '.archimaps/model.json'), 'utf8').includes('services/audit'), 'status never writes the model');

  cli(root, 'run');
  assert.equal(status(root).state, 'current');
});

test('status: index.html and architecture.md must be rendered from the current model.json', () => {
  const root = copyFixture(P);
  cli(root, 'run');
  const html = fs.readFileSync(path.join(root, '.archimaps/index.html'), 'utf8');
  assert.match(html, /<meta name="archimaps-model" content="[0-9a-f]{12}">/);

  cli(root, 'run', '--name', 'Renamed', '--no-render'); // model.json changes, the map does not
  const stale = status(root);
  assert.equal(stale.state, 'outdated');
  assert.equal(stale.outputs.map, 'outdated');
  assert.equal(stale.outputs.overview, 'current');
  cli(root, 'build', '--render-only');
  assert.equal(status(root).state, 'current');

  fs.appendFileSync(path.join(root, '.archimaps/architecture.md'), '\nHand edit.\n');
  const edited = status(root);
  assert.equal(edited.state, 'outdated');
  assert.equal(edited.outputs.overview, 'outdated');

  fs.rmSync(path.join(root, '.archimaps/index.html'));
  cli(root, 'build', '--render-only');
  fs.rmSync(path.join(root, '.archimaps/index.html'));
  const missing = status(root);
  assert.equal(missing.state, 'current', 'a map built with --no-render is not out of date, just absent');
  assert.equal(missing.outputs.map, 'missing');
  assert.ok(missing.warnings.some((w) => /No index\.html/.test(w)));
});

test('status: a cited file that changed without changing the architecture is a warning, not a failure', () => {
  const root = copyFixture(P);
  cli(root, 'run');
  const model = readJson(path.join(root, '.archimaps/model.json'));
  const cited = Object.keys(model.sourceHashes).find((k) => k.endsWith('docker-compose.yml'));
  assert.ok(cited, 'docker-compose.yml is cited as evidence');
  fs.appendFileSync(path.join(root, 'docker-compose.yml'), '\n');
  const res = status(root);
  assert.equal(res.code, 0);
  assert.equal(res.state, 'current');
  assert.ok(res.evidenceChanged.includes(cited));
  assert.ok(res.warnings.some((w) => /cited file\(s\) changed/.test(w)));
});

test('provenance: model.json, architecture.md and the map record the commit; the map itself never counts as a change', { skip: !hasGit && 'git not available' }, () => {
  const root = copyFixture(P);
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'code');
  const head = git(root, 'rev-parse', 'HEAD');

  cli(root, 'run');
  const model = readJson(path.join(root, '.archimaps/model.json'));
  assert.equal(model.source.length, 1);
  assert.equal(model.source[0].commit, head);
  assert.equal(model.source[0].uncommitted, 0, '.archimaps/ itself is not an uncommitted change');
  assert.match(model.source[0].committedAt, /^\d{4}-\d{2}-\d{2}T/);
  const md = fs.readFileSync(path.join(root, '.archimaps/architecture.md'), 'utf8');
  assert.ok(md.includes(`Built from commit ${head.slice(0, 7)}`));
  assert.ok(md.includes('`archimaps status`'));

  cli(root, 'run');
  assert.equal(fs.readFileSync(path.join(root, '.archimaps/architecture.md'), 'utf8'), md, 'no wall clock: rebuilding the same commit is byte-identical');

  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'map');
  const afterMap = status(root);
  assert.equal(afterMap.state, 'current');
  assert.equal(afterMap.source[0].commitsSince, 0, 'committing .archimaps/ is not a commit since the build');

  fs.writeFileSync(path.join(root, 'NOTES.md'), 'Not architecture.\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'docs');
  const later = status(root);
  assert.equal(later.state, 'current');
  assert.equal(later.source[0].commitsSince, 1);

  addAuditService(root);
  cli(root, 'run');
  assert.equal(readJson(path.join(root, '.archimaps/model.json')).source[0].uncommitted, 2);
  assert.match(fs.readFileSync(path.join(root, '.archimaps/architecture.md'), 'utf8'), /with 2 uncommitted file\(s\)/);
});
