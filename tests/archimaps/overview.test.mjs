// architecture.md as a short document: what it leads with, what it leaves to the CLI, and that it does not contradict itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cli, LIB, readJson, tempProject } from './helpers.mjs';

const { numbered } = await import(path.join(LIB, 'context.mjs'));
const { redact } = await import(path.join(LIB, 'redact.mjs'));
const { claimsToCheck } = await import(path.join(LIB, 'insights.mjs'));

const run = (files, analysis) => {
  const root = tempProject(files);
  if (analysis) (fs.mkdirSync(path.join(root, '.archimaps')), fs.writeFileSync(path.join(root, '.archimaps/analysis.json'), JSON.stringify(analysis)));
  cli(root, 'run', '--no-render');
  return { root, model: readJson(path.join(root, '.archimaps/model.json')), md: fs.readFileSync(path.join(root, '.archimaps/architecture.md'), 'utf8') };
};
const PKG = JSON.stringify({ name: 'w', scripts: { dev: 'node src/a.js', test: 'node --test' } }, null, 2);

test('overview: a checked recipe replaces the quoted docs, in the section it is about', () => {
  const evidence = [{ file: 'src/a.js', line: 1 }];
  const { md, root } = run({ 'package.json': PKG, 'README.md': '# W\n\n## Run\n\n```\nnpm install\nnpm run dev\n```\n', 'src/a.js': 'export const a = 1;\n' }, {
    guide: { overview: 'X.', changes: [
      { task: 'Add a page', where: '1. One. 2. Two.', evidence },
      { task: 'Rodar o projeto', about: 'run', where: '1. Start the database. 2. `npm run dev`.', evidence },
      { task: 'Deploy to a server', where: '1. Build. 2. Copy.', evidence },
    ] },
  });
  const section = (t) => md.match(new RegExp(`## ${t}\\n[\\s\\S]*?\\n\\n`))[0];
  assert.match(section('Run, test, ship'), /Rodar o projeto[\s\S]*Start the database[\s\S]*npm run test[\s\S]*Deploy to a server/);
  assert.ok(!section('Run, test, ship').includes('npm install'), 'the README is quoted by query workflow instead');
  assert.match(cli(root, 'query', 'workflow'), /npm install/);
  assert.match(section('Where to change what'), /Add a page/);
  assert.ok(!/Rodar o projeto|Deploy to a server/.test(section('Where to change what')));
  assert.ok(md.indexOf('## Run, test, ship') < md.indexOf('## Units'));
});

test('overview: NODE_ENV in a README is not a requirement, and a doubtful command carries its warning', () => {
  const { md, model } = run({
    'package.json': PKG, 'src/a.js': 'export const a = process.env.API_KEY;\n',
    'README.md': '# W\n\n## Environment\n\nRequired variables:\n\n```\nAPI_KEY=\nNODE_ENV=production\n```\n\n## Deploy\n\n```\nnode dist/a.js\n```\n',
  }, { guide: { overview: 'X.' }, risks: [], annotations: {} });
  assert.deepEqual(model.workflow.needs.filter((n) => n.kind === 'env').map((n) => n.name), ['API_KEY']);
  const id = model.components.find((c) => c.id.startsWith('app:')).id;
  const again = run({ 'package.json': PKG, 'README.md': '# W\n\n## Deploy\n\n```\nnode dist/a.js\n```\n', 'src/a.js': 'export const a = 1;\n' });
  const own = again.model.components.find((c) => c.id.startsWith('app:')).id;
  fs.writeFileSync(path.join(again.root, '.archimaps/analysis.json'), JSON.stringify({ annotations: { [own]: { cautions: [{ importance: 'high', text: 'Nothing builds dist.', evidence: [{ file: 'README.md', line: 6 }] }] } } }));
  cli(again.root, 'run', '--no-render');
  assert.match(fs.readFileSync(path.join(again.root, '.archimaps/architecture.md'), 'utf8'), /node dist\/a\.js {2}# README\.md:6; see "Careful with"/);
  assert.ok(id && !md.includes('see "Careful with"'));
});

test('release document: a step that deletes is kept and marked, never dropped in silence', () => {
  const { root, model } = run({ 'package.json': PKG, 'docs/releasing/README.md': '# Releasing\n\n## Move the tag\n\n```sh\ngit push --delete origin v0\ngit tag -a v0\n```\n' });
  assert.deepEqual(model.workflow.ship.map((c) => [c.run, Boolean(c.removes)]), [['git push --delete origin v0', true], ['git tag -a v0', false]]);
  assert.match(cli(root, 'query', 'workflow'), /git push --delete origin v0` \*\*\(removes something/);
  assert.equal(model.validation.summary.schemaErrors, 0);
});

test('container root: when the image creates a user, the finding says to switch to it', () => {
  const { model } = run({ 'package.json': PKG, Dockerfile: 'FROM node:20\nRUN addgroup --system api && \\\n  adduser --system -G api api\nCMD ["node"]\n' });
  assert.match(model.risks.find((r) => r.rule === 'SEC-CONTAINER-ROOT').detail, /creates the user `api`.*add `USER api`/);
});

test('a framework that only another package needs does not describe the unit', () => {
  const req = 'flask==3.0\n    # via locust\nlocust==2.0\n    # via -r requirements.in\n';
  const { model } = run({ 'load/requirements.txt': req, 'load/locustfile.py': 'from locust import HttpUser\n\ndef index(l):\n    l.client.get("/")\n' });
  const u = model.components.find((c) => c.id.startsWith('app:'));
  assert.deepEqual(u.tech, ['Locust']);
  assert.ok(u.calls.some((c) => c.path === '/'));
  const used = run({ 'web/requirements.txt': req, 'web/app.py': 'from flask import Flask\napp = Flask(__name__)\n' }).model;
  assert.ok(used.components.find((c) => c.id.startsWith('app:')).tech.includes('Flask'), 'imported by the code: it does');
});

test('impact of a database schema: the use cases whose queries go through its client', () => {
  const at = (file, line) => ({ evidence: [{ file, line }] });
  const { root } = run({
    'package.json': JSON.stringify({ name: 'w', dependencies: { '@prisma/client': '5' } }),
    'prisma/schema.prisma': 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\nmodel Note {\n  id Int @id\n}\n',
    'src/client.js': "import { PrismaClient } from '@prisma/client';\nexport const prisma = new PrismaClient();\n",
    'src/notes.js': "import { prisma } from './client';\nexport const list = () => prisma.note.findMany();\nexport const add = (d) => prisma.note.create(d);\n",
  }, { useCases: [{ name: 'Add a note', confidence: 'confirmed', steps: [{ title: 'List', ...at('src/notes.js', 2) }, { title: 'Store', ...at('src/notes.js', 3) }] }] });
  assert.match(cli(root, 'query', 'impact', 'prisma/schema.prisma'), /Use cases to check \(1\)\n- Add a note: step 1 "List".*step 2 "Store"/);
});

test('recipes: a number inside a sentence starts no step', () => {
  assert.deepEqual(numbered('1. A. 2. B. 3. C. 4. Repeat steps 3 and 5. Then stop. 5. End.'), ['1. A.', '2. B.', '3. C.', '4. Repeat steps 3 and 5. Then stop.', '5. End.']);
  assert.deepEqual(numbered('Use: 1) a 2) b'), ['Use:', '1) a', '2) b']);
  assert.deepEqual(numbered('Edit version 2. Nothing else.'), ['Edit version 2. Nothing else.']);
});

test('a recipe for the tests is not preceded by the same commands', () => {
  const { md } = run({ 'package.json': JSON.stringify({ name: 'w', scripts: { test: 'vitest', 'test:e2e': 'playwright test' } }), 'src/a.js': 'export const a = 1;\n' }, {
    guide: { overview: 'X.', changes: [{ task: 'Run the unit tests', about: 'test', where: '1. `npm test`: all. 2. One file: `npm test -- a`.', evidence: [{ file: 'src/a.js', line: 1 }] }] },
  });
  assert.match(md, /\*\*Test\*\*: `npm run test:e2e`\n/);
  assert.match(md, /Numbered recipes were written by the analyst/);
});

test('variables: a unit that behaves differently without one gets its own line', () => {
  const files = { 'a/package.json': '{"name":"a"}', 'a/i.js': 'console.log(process.env.ADDR);\n', 'b/package.json': '{"name":"b"}', 'b/i.js': 'console.log(process.env.ADDR);\n' };
  const first = run(files);
  const ids = first.model.components.filter((c) => c.env?.length).map((c) => c.id);
  assert.equal(ids.length, 2);
  const annotations = Object.fromEntries(ids.map((id, i) => [id, { env: { ADDR: { purpose: 'Address.', ifMissing: i ? 'It raises.' : 'It panics.' } } }]));
  fs.writeFileSync(path.join(first.root, '.archimaps/analysis.json'), JSON.stringify({ annotations }));
  cli(first.root, 'run', '--no-render');
  const md = fs.readFileSync(path.join(first.root, '.archimaps/architecture.md'), 'utf8');
  assert.match(md, /`ADDR` \(a\): Address\. If missing: It panics\./);
  assert.match(md, /`ADDR` \(b\): Address\. If missing: It raises\./);
});

test('redaction leaves optional chaining alone and still masks a value; "not only" is no absolute', () => {
  assert.equal(redact('const password = payload.password?.trim();'), 'const password = payload.password?.trim();');
  assert.equal(redact('password = hunter2?x'), 'password = ***');
  const seen = (text) => claimsToCheck({ annotations: { 'app:x': { rules: [{ text, evidence: [{ file: 'a.js', line: 1, snippet: 'x' }] }] } } }, () => 'x').length;
  assert.equal(seen('Set it in the shell, not only in the file.'), 0);
  assert.equal(seen('Only the author may edit.'), 1);
});

test('query where: everything recorded about a file, its risks and what other components say of it included', () => {
  const files = { 'package.json': PKG, 'src/a.js': 'export const a = 1;\nexport const b = 2;\n' };
  const { root, model } = run(files);
  const id = model.components.find((c) => c.id.startsWith('app:')).id;
  fs.writeFileSync(path.join(root, '.archimaps/analysis.json'), JSON.stringify({
    components: [{ id: 'ext:mail', name: 'Mail', kind: 'external-api', confidence: 'confirmed', evidence: [{ file: 'src/a.js', line: 1 }], cautions: [{ text: 'It is slow.', evidence: [{ file: 'src/a.js', line: 2 }] }] }],
    risks: [{ rule: 'leak', severity: 'high', category: 'security', title: 'It leaks', detail: 'All of it.', why: 'w', fix: 'f', components: [id], evidence: [{ file: 'src/a.js', line: 2 }] }],
  }));
  cli(root, 'run', '--no-render');
  const out = cli(root, 'query', 'where', 'src/a.js');
  assert.match(out, /Careful \(Mail\): It is slow\./);
  assert.match(out, /Risk \[high\]: It leaks\. All of it\. — .*src\/a\.js:2/);
  assert.match(cli(root, 'query', 'impact', 'src/a.js'), /Open risks in these files \(1\)\n- \[high\] It leaks/);
});

test('impact in C# and Java follows the types one file declares and another writes', () => {
  const { root } = run({
    'svc/svc.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>',
    'svc/IStore.cs': 'namespace S;\npublic interface IStore { }\n',
    'svc/RedisStore.cs': 'namespace S;\n// IOther is not here\npublic class RedisStore : IStore { }\n',
    'svc/Startup.cs': 'namespace S;\npublic class Startup {\n  void C() { Add<IStore, RedisStore>(); }\n}\n',
    'svc/Other.cs': 'namespace S;\n// IStore in a comment\npublic class Other { string s = "IStore"; }\n',
  });
  const out = cli(root, 'query', 'dependents', 'svc/IStore.cs');
  assert.match(out, /svc\/RedisStore\.cs/);
  assert.match(out, /svc\/Startup\.cs — .*Startup\.cs:3/);
  assert.doesNotMatch(out, /Other\.cs/);
});
