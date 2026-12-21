// Discovery Engine: walker, comment stripping, redaction and detectors.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { copyFixture, tempProject, LIB } from './helpers.mjs';

const { scan } = await import(path.join(LIB, 'scanner.mjs'));
const { stripComments } = await import(path.join(LIB, 'source.mjs'));
const { redact } = await import(path.join(LIB, 'redact.mjs'));
const { walk } = await import(path.join(LIB, 'walk.mjs'));

const facts = (inv, type, pred = () => true) => inv.facts.filter((f) => f.type === type && pred(f));

test('comment stripping keeps URLs and line numbers', () => {
  const src = "const a = 'http://x:1/y'; // comment\n/* block\n still */ const b = 2;\n# not a comment in js";
  const out = stripComments(src, 'js');
  assert.equal(out.split('\n').length, src.split('\n').length);
  assert.match(out, /http:\/\/x:1\/y/);
  assert.doesNotMatch(out, /\/\/ comment|block|still/);
  assert.match(out, /# not a comment in js/, 'hash is not a comment in JS');
  const py = stripComments('url = "redis://cache:6379"  # cache\n', 'py');
  assert.match(py, /redis:\/\/cache:6379/);
  assert.doesNotMatch(py, /# cache/);
});

test('redaction masks credentials, tokens and secret assignments', () => {
  assert.equal(redact('postgres://orders:orderspw@orders-db:5432/orders'), 'postgres://***:***@orders-db:5432/orders');
  assert.match(redact('STRIPE_KEY=sk_live_abcdefghijklmnop1234'), /\*\*\*/);
  assert.doesNotMatch(redact('password: hunter2'), /hunter2/);
  assert.doesNotMatch(redact('aws = "AKIAABCDEFGHIJKLMNOP"'), /AKIA/);
  // env references are not secrets and stay readable
  assert.equal(redact('password=os.getenv("DB_PASSWORD")'), 'password=os.getenv("DB_PASSWORD")');
});

test('walker honours .gitignore and default excludes', () => {
  const dir = tempProject({
    '.gitignore': 'secret/\n*.log\n',
    'secret/keys.js': 'x',
    'app.log': 'x',
    'node_modules/pkg/index.js': 'x',
    'src/index.js': 'x',
    '.env.example': 'A=1',
  });
  const files = walk(dir).files.map((f) => f.rel).sort();
  assert.deepEqual(files, ['.env.example', '.gitignore', 'src/index.js']);
});

test('microservices: detectors extract evidence-carrying facts', () => {
  const root = copyFixture('microservices');
  const inv = scan([root], { baseDir: root });
  assert.equal(inv.errors.length, 0);
  assert.equal(facts(inv, 'manifest').length, 6);
  assert.equal(facts(inv, 'compose-service').length, 8);

  const produce = facts(inv, 'message', (f) => f.role === 'producer').map((f) => `${f.file}|${f.topic}`).sort();
  assert.deepEqual(produce, ['services/orders/src/events/publisher.js|order.created', 'services/payments/app/producer.py|payment.completed']);
  const consume = facts(inv, 'message', (f) => f.role === 'consumer').map((f) => `${f.file}|${f.topic}`).sort();
  assert.deepEqual(consume, ['services/notifications/main.go|payment.completed', 'services/payments/app/consumer.py|order.created']);

  const stripe = facts(inv, 'http-call', (f) => f.url?.host === 'api.stripe.com');
  assert.equal(stripe.length, 1, 'multi-line requests.post call is captured');
  const mount = facts(inv, 'route-mount');
  assert.deepEqual(mount.map((m) => [m.prefix, m.target]), [['/api', 'services/orders/src/routes/orders.js']]);
  assert.deepEqual(facts(inv, 'proxy').map((p) => p.target.host).sort(), ['orders', 'payments']);

  // every fact carries a file:line evidence with a snippet
  for (const f of inv.facts) {
    assert.ok(f.evidence?.length, `${f.type} has evidence`);
    assert.ok(f.evidence[0].file && f.evidence[0].line >= 1);
  }
  // secrets never reach the inventory
  assert.doesNotMatch(JSON.stringify(inv.facts), /orderspw/);
});

test('monolith: comments and docs do not create facts (negative)', () => {
  const root = copyFixture('monolith');
  const inv = scan([root], { baseDir: root });
  const techs = facts(inv, 'lib-import').map((f) => f.tech);
  assert.ok(techs.includes('PostgreSQL'));
  assert.ok(!techs.includes('Redis'), 'commented-out redis require must be ignored');
  assert.equal(facts(inv, 'message').length, 0, 'Kafka mentioned only in docs');
  assert.equal(facts(inv, 'endpoint-literal').length, 0, 'commented redis:// URL is ignored');
  assert.ok(!inv.facts.some((f) => f.file?.startsWith('docs/')));
});

test('infra: kubernetes, helm, terraform, serverless and CI facts', () => {
  const root = copyFixture('infra');
  const inv = scan([root], { baseDir: root });
  assert.deepEqual(facts(inv, 'k8s-workload').map((w) => `${w.kind}/${w.name}`).sort(), ['CronJob/nightly-report', 'Deployment/api', 'StatefulSet/cache']);
  assert.deepEqual(facts(inv, 'k8s-service').map((s) => s.name).sort(), ['api', 'cache']);
  assert.equal(facts(inv, 'k8s-ingress')[0].rules[0].service, 'api');
  assert.deepEqual(facts(inv, 'tf-resource').map((r) => r.resourceType).sort(), ['aws_db_instance', 'aws_eks_cluster', 'aws_iam_role', 'aws_lambda_function', 'aws_s3_bucket', 'aws_sqs_queue']);
  assert.equal(facts(inv, 'helm-chart')[0].dependencies[0].name, 'postgresql');
  assert.equal(facts(inv, 'serverless-fn')[0].events.length, 2);
  // Secret-backed env vars are recorded by name only
  const api = facts(inv, 'k8s-workload', (w) => w.name === 'api')[0];
  const dbEnv = api.containers[0].env.find((e) => e.name === 'DATABASE_URL');
  assert.equal(dbEnv.fromSecret, true);
  assert.equal(dbEnv.endpoint, null);
});

test('walker skips coding-agent folders and installed skills, keeps CI workflows', () => {
  const dir = tempProject({
    'src/index.js': "fetch('http://billing:8080/charge')\n",
    '.agents/skills/archimaps/SKILL.md': '---\nname: archimaps\n---\n',
    '.agents/skills/archimaps/scripts/x.mjs': "fetch('http://should-not-appear:1/')\n",
    '.claude/settings.json': '{}',
    '.github/skills/helper/SKILL.md': '---\nname: helper\n---\n',
    '.github/skills/helper/run.js': "fetch('http://also-not:2/')\n",
    '.github/workflows/ci.yml': 'on: push\njobs: {}\n',
  });
  const rels = walk(dir).files.map((f) => f.rel);
  assert.ok(rels.includes('src/index.js'));
  assert.ok(rels.includes('.github/workflows/ci.yml'), 'CI workflows are still scanned');
  assert.ok(!rels.some((r) => r.startsWith('.agents/') || r.startsWith('.claude/') || r.startsWith('.github/skills/')), rels.join(', '));
});

test('walker skips test, fixture and example folders by default and reports them (negative)', () => {
  const dir = tempProject({
    'src/index.js': 'x',
    'tests/fixtures/docker-compose.yml': 'services:\n  db:\n    image: postgres:16\n',
    'examples/demo/package.json': '{}',
    'services/api/__tests__/a.test.js': 'x',
    'env/prod/main.tf': 'resource "aws_sqs_queue" "jobs" {}\n',
    'tools/env/pyvenv.cfg': 'home = /usr/bin\n',
    'tools/env/lib/site.py': 'x',
  });
  const { files, skipped } = walk(dir);
  const rels = files.map((f) => f.rel).sort();
  assert.deepEqual(rels, ['env/prod/main.tf', 'src/index.js'], 'env/ is kept unless it is a virtualenv');
  assert.deepEqual(skipped.testDirs.sort(), ['examples', 'services/api/__tests__', 'tests']);
  const all = walk(dir, { scanTestDirs: true }).files.map((f) => f.rel);
  assert.ok(all.includes('tests/fixtures/docker-compose.yml'));

  const inv = scan([dir], { baseDir: dir });
  assert.equal(facts(inv, 'compose-service').length, 0, 'test compose files never become infrastructure');
  assert.equal(inv.skipped.testDirs.length, 3);
});

test('entities: tables and models from migrations and ORMs', () => {
  const dir = tempProject({
    'db/migrations/001_init.sql': '-- CREATE TABLE commented_out (id int);\nCREATE TABLE IF NOT EXISTS public.orders (\n  id serial\n);\ncreate table "line_items" (id int);\n',
    'prisma/schema.prisma': 'datasource db { provider = "postgresql" }\nmodel User {\n  id Int @id\n}\n// model Ghost {\n',
    'app/models.py': 'from django.db import models\nclass Invoice(models.Model):\n    pass\nclass Helper:\n    pass\n',
    'src/entity/Customer.ts': "@Entity('customers')\nexport class Customer {}\n",
    'src/main/java/A.java': '@Entity\n@Table(name = "accounts")\npublic class Account {}\n',
    'Data/Ctx.cs': 'public DbSet<Product> Products { get; set; }\n',
    'models/user.go': 'func (User) TableName() string { return "app_users" }\n',
  });
  const names = facts(scan([dir], { baseDir: dir }), 'entity').map((f) => `${f.tech}:${f.name}`).sort();
  assert.deepEqual(names, ['Django ORM:Invoice', 'EF Core:Products', 'GORM:app_users', 'JPA:accounts', 'Prisma:User', 'SQL:line_items', 'SQL:orders', 'TypeORM:customers']);
});

test('manifests: Nx project.json and deployable Bazel packages are units; library-only BUILD files are not', () => {
  const dir = tempProject({
    'apps/api/project.json': JSON.stringify({ name: 'api', projectType: 'application', implicitDependencies: ['util'] }, null, 2),
    'libs/util/project.json': JSON.stringify({ name: 'util', projectType: 'library', sourceRoot: 'libs/util/src' }, null, 2),
    'tsconfig/project.json': JSON.stringify({ compilerOptions: {} }),
    'services/orders/BUILD.bazel': 'go_library(\n    name = "lib",\n    deps = ["//libs/shared:go_default_library"],\n)\n\ngo_binary(\n    name = "orders",\n    embed = [":lib"],\n)\n',
    'libs/shared/BUILD': 'go_library(\n    name = "go_default_library",\n)\n',
  });
  const m = facts(scan([dir], { baseDir: dir }), 'manifest');
  assert.deepEqual(m.map((x) => `${x.ecosystem}:${x.dir}`).sort(), ['bazel:services/orders', 'nx:apps/api', 'nx:libs/util']);
  const bazel = m.find((x) => x.ecosystem === 'bazel');
  assert.deepEqual(bazel.deps.map((d) => d.name), ['//libs/shared']);
  assert.deepEqual(bazel.bazelTargets, ['go_binary:orders']);
});
