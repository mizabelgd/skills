// Validation Engine: nothing reaches model.json without traceable evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { copyFixture, tempProject, LIB } from './helpers.mjs';

const { scan } = await import(path.join(LIB, 'scanner.mjs'));
const { analyze } = await import(path.join(LIB, 'analyzer.mjs'));
const { validateModel } = await import(path.join(LIB, 'validate.mjs'));
const { mergeModel } = await import(path.join(LIB, 'model-ops.mjs'));

function baseModel(files) {
  const dir = tempProject(files);
  const base = analyze(scan([dir], { baseDir: dir }));
  return { dir, base };
}
const FILES = {
  'package.json': JSON.stringify({ name: 'svc', dependencies: { express: '4' } }, null, 2),
  'src/a.js': "import express from 'express';\nimport { helper } from './b.js';\n\nconst app = express();\napp.get('/a', (q, r) => r.send(helper()));\n",
  'src/b.js': "export function helper() {\n  return 'b';\n}\n",
};
const comp = (id, extra = {}) => ({ id, name: id, kind: 'service', confidence: 'confirmed', evidence: [], ...extra });

test('generated models pass schema and evidence checks untouched', () => {
  for (const fx of ['microservices', 'monolith', 'infra']) {
    const root = copyFixture(fx);
    const v = validateModel(analyze(scan([root], { baseDir: root })), { baseDir: root });
    assert.equal(v.validation.schemaErrors.length, 0, `${fx}: ${v.validation.schemaErrors.join('; ')}`);
    assert.equal(v.validation.rejected.length, 0, fx);
    assert.equal(v.validation.droppedEvidence.length, 0, fx);
    assert.ok(Object.keys(v.sourceHashes).length > 0);
  }
});

test('E1/C1: fabricated file evidence is dropped and the claim rejected', () => {
  const { dir, base } = baseModel(FILES);
  const overlay = { components: [comp('app:x/ghost', { origin: 'analyst', evidence: [{ file: 'src/ghost.js', line: 3, snippet: 'ghost()' }] })] };
  const v = validateModel(mergeModel(base, overlay), { baseDir: dir });
  assert.ok(!v.components.some((c) => c.id === 'app:x/ghost'));
  assert.ok(v.validation.rejected.some((r) => r.id === 'app:x/ghost' && /C1/.test(r.reason)));
  assert.ok(v.validation.droppedEvidence.some((d) => /E1/.test(d.reason)));
});

test('E2: wrong snippets are dropped, nearby ones relocated', () => {
  const { dir, base } = baseModel(FILES);
  const id = base.components.find((c) => c.kind === 'service').id;
  const overlay = {
    annotations: {
      [id]: {
        evidence: [
          { file: 'src/a.js', line: 3, snippet: "app.get('/a', (q, r) => r.send(helper()));" }, // real line is 5 -> relocated
          { file: 'src/a.js', line: 1, snippet: 'this text is not in the file at all' }, // dropped
        ],
      },
    },
  };
  const v = validateModel(mergeModel(base, overlay), { baseDir: dir });
  const c = v.components.find((x) => x.id === id);
  assert.ok(c.evidence.some((e) => e.file === 'src/a.js' && e.line === 5));
  assert.equal(v.validation.summary.relocatedEvidence, 1);
  assert.ok(v.validation.droppedEvidence.some((d) => /E2/.test(d.reason)));
});

test('R2: a runtime call backed only by imports is downgraded', () => {
  const { dir, base } = baseModel(FILES);
  const svc = base.components.find((c) => c.kind === 'service').id;
  const overlay = {
    components: [comp('ext:helper-api', { kind: 'external-api', confidence: 'inferred', rationale: 'test', evidence: [{ file: 'src/b.js', line: 1, snippet: 'export function helper() {' }] })],
    relations: [{ kind: 'runtime-call', from: svc, to: 'ext:helper-api', confidence: 'confirmed', evidence: [{ file: 'src/a.js', line: 2, snippet: "import { helper } from './b.js';" }] }],
  };
  const v = validateModel(mergeModel(base, overlay), { baseDir: dir });
  const r = v.relations.find((x) => x.to === 'ext:helper-api');
  assert.equal(r.confidence, 'inferred');
  assert.match(r.rationale, /R2/);
  assert.ok(v.validation.downgraded.some((d) => d.id === r.id && /R2/.test(d.reason)));
});

test('R1/C2/C3/F1: dangling relations, missing rationale, fake declarations, weak flows', () => {
  const { dir, base } = baseModel(FILES);
  const svc = base.components.find((c) => c.kind === 'service').id;
  const good = { file: 'src/a.js', line: 5, snippet: "app.get('/a', (q, r) => r.send(helper()));" };
  const overlay = {
    components: [
      comp('ext:a', { kind: 'external-api', evidence: [good] }),
      comp('ext:b', { kind: 'external-api', confidence: 'inferred', evidence: [good] }), // no rationale
      comp('ext:c', { kind: 'external-api', confidence: 'declared', evidence: [good] }), // analyst cannot declare
    ],
    relations: [
      { id: 'r-dangling', kind: 'runtime-call', from: svc, to: 'ext:nowhere', confidence: 'confirmed', evidence: [good] },
      { id: 'r-ok', kind: 'runtime-call', from: svc, to: 'ext:a', confidence: 'confirmed', evidence: [good] },
      { id: 'r-weak', kind: 'runtime-call', from: 'ext:a', to: 'ext:b', confidence: 'inferred', rationale: 'guess', evidence: [good] },
    ],
    flows: [{ id: 'flow:x', name: 'X', steps: ['r-ok', 'r-weak', 'r-missing'], confidence: 'confirmed' }],
  };
  const v = validateModel(mergeModel(base, overlay), { baseDir: dir });
  assert.ok(v.validation.rejected.some((r) => r.id === 'r-dangling' && /R1/.test(r.reason)));
  assert.equal(v.components.find((c) => c.id === 'ext:b').confidence, 'unverified');
  assert.equal(v.components.find((c) => c.id === 'ext:c').confidence, 'inferred');
  const flow = v.flows.find((f) => f.id === 'flow:x');
  assert.deepEqual(flow.steps, ['r-ok', 'r-weak']);
  assert.equal(flow.confidence, 'inferred');
});

test('E3: secrets never reach model.json', () => {
  for (const [fx, secret] of [['microservices', 'orderspw'], ['monolith', 's3cretpw']]) {
    const root = copyFixture(fx);
    const v = validateModel(analyze(scan([root], { baseDir: root })), { baseDir: root });
    assert.doesNotMatch(JSON.stringify(v), new RegExp(secret), `${fx} leaks ${secret}`);
  }
  const { dir, base } = baseModel({ ...FILES, 'src/k.js': "const stripe = 'sk_live_51HxYzABCDEFGHIJKLMNOP';\n" });
  const overlay = { annotations: { [base.components[0].id]: { evidence: [{ file: 'src/k.js', line: 1, snippet: "const stripe = 'sk_live_51HxYzABCDEFGHIJKLMNOP';" }] } } };
  const v = validateModel(mergeModel(base, overlay), { baseDir: dir });
  assert.doesNotMatch(JSON.stringify(v), /sk_live_51HxYz/);
});

test('E2: a snippet masked by another version still matches; the rest of the line must agree', () => {
  const { dir, base } = baseModel({ ...FILES, 'src/hash.js': "import { helper } from './b.js';\nconst hashedPassword = await bcrypt.hash(password, 10);\n" });
  const id = base.components.find((c) => c.kind === 'service').id;
  const cite = (snippet) => validateModel(mergeModel(base, { annotations: { [id]: { evidence: [{ file: 'src/hash.js', line: 2, snippet }] } } }), { baseDir: dir }).validation;
  assert.equal(cite('const hashedPassword = *** bcrypt.hash(password, 10);').droppedEvidence.length, 0);
  assert.equal(cite('const hashedPassword = *** argon2.hash(password, 10);').droppedEvidence.length, 1);
  assert.equal(cite('***').droppedEvidence.length, 1);
});

test('a store the analyst names replaces the "target unknown" placeholder and its question', () => {
  const { dir, base } = baseModel({ 'package.json': JSON.stringify({ name: 'svc', dependencies: { express: '4', pg: '8' } }), 'src/a.js': "import pg from 'pg';\nimport express from 'express';\nconst pool = new pg.Pool();\nexpress().listen(1);\n" });
  const holder = base.components.find((c) => c.id.startsWith('unresolved:'));
  assert.ok(holder);
  const from = base.relations.find((r) => r.to === holder.id).from;
  const evidence = [{ file: 'src/a.js', line: 3 }];
  const overlay = (confidence) => ({
    components: [comp('database:x/orders', { kind: 'database', tech: ['PostgreSQL'], evidence })],
    relations: [{ from, to: 'database:x/orders', kind: 'runtime-call', confidence, rationale: 'a guess', evidence }],
  });
  const has = (v) => [v.components.some((c) => c.id === holder.id), v.unknowns.some((u) => /PostgreSQL/.test(u.subject))];
  assert.deepEqual(has(validateModel(mergeModel(base, overlay('confirmed')), { baseDir: dir })), [false, false]);
  assert.deepEqual(has(validateModel(mergeModel(base, overlay('inferred')), { baseDir: dir })), [true, true]);
});
