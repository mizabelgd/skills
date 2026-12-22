// The implementation level: modules of a monolith, pages and actions, foreign keys, environment
// variables, and what the analyst explains (guide, areas, rules, use cases, lifecycles).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { copyFixture, tempProject, cli, cliJson, readJson, ROOT, LIB } from './helpers.mjs';

const { importUses } = await import(path.join(LIB, 'detectors/routes.mjs'));
const { pathMatcher } = await import(path.join(LIB, 'insights.mjs'));
const OVERLAY = path.join(ROOT, 'examples/archimaps/toolshed/.archimaps/analysis.json');
const model = (root) => readJson(path.join(root, '.archimaps/model.json'));
const byId = (m, id) => m.components.find((c) => c.id === id);
const rel = (m, from, to, kind = 'code-dependency') => m.relations.find((r) => r.kind === kind && r.from === from && r.to === to);

/** The full-stack fixture with the example's overlay; `edit` changes the overlay before the build. */
function explained(edit) {
  const root = copyFixture('fullstack');
  cli(root, 'run');
  const overlay = readJson(OVERLAY);
  edit?.(overlay);
  fs.writeFileSync(path.join(root, '.archimaps/analysis.json'), JSON.stringify(overlay));
  const summary = JSON.parse(cli(root, 'build'));
  return { root, m: model(root), summary };
}

test('full-stack Next.js is an application whose modules carry the structure', () => {
  const root = copyFixture('fullstack');
  cli(root, 'run');
  const m = model(root);
  const app = byId(m, 'app:fullstack/.');
  assert.equal(app.kind, 'application');
  assert.deepEqual(m.components.filter((c) => c.kind === 'module').map((c) => c.name).sort(), ['app', 'db', 'domain', 'scripts', 'server', 'ui']);
  assert.equal(rel(m, 'mod:fullstack/src/app', 'mod:fullstack/src/server').count, 13);
  // late-fee.test.ts imports the database: a test does not make the domain depend on it
  assert.equal(rel(m, 'mod:fullstack/src/domain', 'mod:fullstack/src/db'), undefined);
  assert.equal(rel(m, 'mod:fullstack/src/domain', 'mod:fullstack/src/server'), undefined);
  assert.deepEqual(app.properties.keyFiles[0], { file: 'src/db/client.ts', importedBy: 8 });

  const names = app.interfaces.map((i) => `${i.type} ${i.path || i.name}`);
  for (const x of ['page /tools', 'page /tools/:id', 'action borrowTool', 'action returnTool', 'http /api/health']) assert.ok(names.includes(x), `${x} not in ${names}`);
  const loans = app.entities.find((e) => e.name === 'loans');
  assert.deepEqual(loans.references.map((r) => r.to).sort(), ['members', 'tools'], 'the key declared over several lines counts too');
  assert.deepEqual(app.env.map((v) => v.name), ['DATABASE_URL', 'PAYMENTS_KEY', 'REMINDERS_TOKEN']);
  assert.equal(m.unknowns.length, 0);
  assert.equal(m.risks.length, 0, JSON.stringify(m.risks.map((r) => r.id)));
});

test('a large module is split into its subfolders, and small ones stay in it', () => {
  const files = { 'package.json': '{"name":"mono","dependencies":{"express":"4"}}', 'src/server.js': 'const e = require("express"); e().get("/x", () => {}); require("./core/billing/a0");', 'src/web/a.js': '', 'src/web/b.js': '' };
  for (const d of ['billing', 'orders']) for (let i = 0; i < 8; i++) files[`src/core/${d}/a${i}.js`] = i ? `require("./a0");` : d === 'orders' ? 'require("../billing/a0");' : '';
  files['src/core/tiny/one.js'] = '';
  const root = tempProject(files);
  cli(root, 'run');
  const m = model(root);
  const r = m.project.roots[0].id;
  assert.equal(byId(m, `mod:${r}/src/core/billing`).parent, `mod:${r}/src/core`);
  assert.ok(rel(m, `mod:${r}/src/core/orders`, `mod:${r}/src/core/billing`));
  assert.equal(byId(m, `mod:${r}/src/core/tiny`), undefined);
});

test('a private .env: no leak, no false alarm, and a managed store without its host', () => {
  const root = tempProject({
    '.gitignore': '.env\n',
    '.env': 'DATABASE_URL=postgres://u:p4ssw0rd-x@ep-private-host.eu.neon.tech/db\nDIRECT_URL=postgres://u:p4ssw0rd-x@ep-private.eu.neon.tech/db\n',
    'package.json': '{"name":"api","dependencies":{"express":"4","pg":"8"}}',
    'index.js': 'const e = require("express"); const { Pool } = require("pg");\nnew Pool({ connectionString: process.env.DATABASE_URL });\nnew Pool({ connectionString: process.env.DIRECT_URL });\ne().get("/x", () => {});\n',
  });
  spawnSync('git', ['init', '-q'], { cwd: root });
  cli(root, 'run');
  const m = model(root);
  assert.deepEqual(m.components.filter((c) => c.kind === 'database').map((c) => c.name), ['PostgreSQL (Neon)']);
  assert.equal(m.components.filter((c) => c.kind === 'external-api').length, 0);
  assert.equal(m.risks.filter((r) => r.rule.startsWith('SEC-SECRET')).length, 0);
  for (const f of ['model.json', 'architecture.md', 'index.html']) assert.ok(!/ep-private|p4ssw0rd/.test(fs.readFileSync(path.join(root, '.archimaps', f), 'utf8')), `${f} holds the private host`);

  spawnSync('git', ['add', '-f', '.env'], { cwd: root });
  cli(root, 'run');
  assert.ok(model(root).risks.some((r) => r.rule === 'SEC-SECRET-LITERAL'), 'a tracked .env is a committed secret');
});

test('the overlay explains the implementation, and everything it cites is checked', () => {
  const { root, m, summary } = explained();
  assert.deepEqual(summary.validation, { rejected: 0, downgraded: 0, droppedEvidence: 0, schemaErrors: 0, warnings: 0 });
  assert.deepEqual(summary.explained.missing, []);
  const borrow = m.useCases.find((u) => u.id === 'usecase:borrow-a-tool');
  assert.equal(borrow.steps[2].component, 'mod:fullstack/src/server', 'the component comes from the file');
  assert.equal(m.useCases[1].steps.at(-1).component, 'ext:stripe');
  // the grouping is the analyst's; the imports between areas are measured
  assert.equal(byId(m, 'area:borrowing').confidence, 'inferred');
  assert.equal(rel(m, 'area:returning', 'area:borrowing').count, 1);
  assert.equal(rel(m, 'area:borrowing', 'area:returning'), undefined);

  const md = fs.readFileSync(path.join(root, '.archimaps/architecture.md'), 'utf8');
  for (const h of ['## Concepts', '## Business areas', '## Rules the code holds', '## Careful with', '## Where to change what', '## Environment variables']) assert.ok(md.includes(h), h);
  assert.match(cli(root, 'query', 'usecases', 'borrow'), /3\. \[server\] Lock the tool row.*borrowing\.ts:10/);
  assert.match(cli(root, 'query', 'env'), /PAYMENTS_KEY[\s\S]*missing/i);
  assert.match(cli(root, 'query', 'where', 'src/domain/loan.ts'), /Borrowing/);
  assert.ok(!cli(root, 'export', '--format', 'mermaid', '--view', 'service').includes('area'), 'areas are not containers');
});

test('claims that do not hold are dropped or rejected, never kept', () => {
  const bad = [{ file: 'src/server/borrowing.ts', line: 9999 }];
  const { m } = explained((o) => {
    o.guide.concepts.push({ name: 'Ghost', definition: 'Not in the code.', evidence: bad });
    o.annotations['mod:fullstack/src/domain'].rules.push({ text: 'No proof.', evidence: [] });
    o.areas.push({ name: 'Nowhere', files: ['src/nowhere/**'], responsibilities: 'x' });
    o.useCases[0].steps[1].evidence = bad;
    o.useCases.push({ name: 'Too short', steps: [{ title: 'One', evidence: [{ file: 'src/domain/loan.ts', line: 1 }] }] });
    o.lifecycles[0].transitions.push({ from: 'retired', to: 'sold', evidence: [{ file: 'src/domain/loan.ts', line: 1 }] });
  });
  assert.ok(!m.guide.concepts.some((c) => c.name === 'Ghost'));
  assert.equal(byId(m, 'mod:fullstack/src/domain').rules.length, 2);
  assert.equal(byId(m, 'area:nowhere'), undefined);
  assert.equal(m.useCases.length, 2);
  assert.equal(m.useCases[0].steps.length, 7);
  assert.equal(m.useCases[0].confidence, 'inferred');
  assert.equal(m.lifecycles[0].transitions.length, 3);
  const reasons = m.validation.rejected.map((r) => r.reason).join(' ');
  for (const rule of ['G1', 'A1', 'U1']) assert.ok(reasons.includes(`(${rule})`), `${rule} not in: ${reasons}`);
  assert.ok(m.validation.warnings.some((w) => w.includes('(L1)')));
});

test('seal and stale track the implementation level', () => {
  const { root } = explained();
  cli(root, 'seal');
  assert.equal(cliJson(root, 'stale').needsAnalyst, false);
  fs.appendFileSync(path.join(root, 'src/domain/loan.ts'), '\nexport const NEW_RULE = 1;\n');
  cli(root, 'run');
  const s = cliJson(root, 'stale');
  assert.equal(s.needsAnalyst, true);
  assert.ok(JSON.stringify(s).includes('usecase:borrow-a-tool'), JSON.stringify(s).slice(0, 600));
});

test('area patterns: folders, globs, and characters that frameworks put in folder names', () => {
  const hit = (g, f) => pathMatcher(g)(f);
  assert.ok(hit('src/app/(shed)/tools', 'src/app/(shed)/tools/[id]/page.tsx'));
  assert.ok(!hit('src/app/(shed)/tools', 'src/app/(shed)/toolshed.ts'));
  assert.ok(hit('src/**/loan*.ts', 'src/domain/loan.ts'));
  assert.ok(hit('src/{ui,domain}/*.ts', 'src/domain/loan.ts'));
  assert.ok(!hit('src/*.ts', 'src/domain/loan.ts'));
});

test('a request is traced through the files its handler uses', () => {
  const root = copyFixture('fullstack');
  cli(root, 'run');
  const m = model(root);
  const app = byId(m, 'app:fullstack/.');
  const trace = (path) => app.interfaces.find((i) => i.path === path).trace;
  assert.deepEqual(trace('borrowTool').hops.map((h) => `${h.from.split('/').pop()}>${h.to.split('/').pop()}`).sort(), ['app>server', 'server>db', 'server>domain']);
  assert.deepEqual(trace('/api/health').hops, []);
  // negative: a page links to an action, but the action is another request; widgets take no part
  assert.ok(!trace('/tools/:id').files.some((f) => /actions\.ts|src\/ui|borrowing/.test(f)), trace('/tools/:id').files.join(', '));
  assert.ok(!JSON.stringify(m).includes('"uses"'), 'scanner-only data stays out of the model');

  const ret = cliJson(root, 'query', 'endpoint', 'toolshed', 'returnTool', '--full');
  assert.deepEqual(ret.effects.map((e) => e.target.name).sort(), ['Stripe API', 'db']);
  const borrow = cliJson(root, 'query', 'endpoint', 'toolshed', 'borrowTool', '--full');
  assert.deepEqual(borrow.effects.map((e) => e.target.name), ['db'], 'borrowing never charges');
});

test('importUses: each handler of a file keeps its own imports, through local helpers too', () => {
  const code = ["import a from './a';", 'import {', '  b as bee,', "} from './b';", "import { c } from './c';", 'function helper() {', '  return c();', '}', 'export async function one() {', '  a();', '}', 'export const two = async () => {', '  bee(helper());', '};'];
  const uses = importUses(code);
  assert.deepEqual(uses(8), [1]);
  assert.deepEqual(uses(11), [4, 5]);
});
