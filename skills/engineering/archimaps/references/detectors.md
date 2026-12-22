# Detectors: coverage and extension

The Discovery Engine runs every detector whose `match(rel, lang)` accepts a file. Detectors see the file's raw lines and a **comment-stripped** copy, so commented-out code never produces facts. Each detector returns *facts*, never conclusions; the Analyzer decides what they mean.

| Detector | Files | Facts |
|---|---|---|
| `manifests` | package.json, requirements*.txt, pyproject.toml, Pipfile, setup.py, go.mod, pom.xml, build.gradle(.kts), *.csproj, Cargo.toml, composer.json, Gemfile, Nx project.json, Bazel BUILD / BUILD.bazel | `manifest` (name, deps with line numbers, workspaces/modules) |
| `routes` | source files, *.proto, *.graphql | `route`, `route-mount`: see the frameworks table below. In JavaScript also `verb-call` and `http-binding` (`http-verbs.mjs`): `x.get('/path')` and what each file says `x` is |
| `clients` | source files, schema.prisma, application*.yml/.properties | `lib-import`, `message`, `http-call`, `env-read`, `endpoint-literal`, `orm-provider` |
| `imports` | source files | `import` (resolved to a file when relative/aliased), `code-package` (Java/C# packages) |
| `runtime` | Dockerfile, docker-compose*.yml, .env*, nginx conf, Procfile, application/appsettings/config files, vite/next config | `dockerfile`, `compose-service`, `env-def`, `config-endpoint`, `proxy`, `process`, `orm-provider` |
| `orchestration` | Kubernetes YAML, Helm Chart.yaml / values | `k8s-workload`, `k8s-service`, `k8s-ingress`, `k8s-config`, `helm-chart`, `helm-values` |
| `iac` | *.tf, serverless.yml, CI workflows | `tf-resource`, `tf-module`, `tf-provider`, `serverless-fn`, `pipeline`, `ci-command` (test, check and release commands of a pipeline, with the folders they run in). A GitHub Actions `pipeline` also says what starts it and which inputs it asks for |
| `grpc` | *.proto, source files | `proto-service`, `grpc-server` (an implementation is registered), `grpc-client` (a stub is created, and the methods the file calls) |
| `workflow` | package.json, composer.json, Nx project.json, Makefile, justfile, Taskfile, Dockerfile header comments, README, CONTRIBUTING, development, install, release and deployment documents, .nvmrc and other version files, .env.example | `command` (setup, run, test, check, build, data, ship), `doc-section` (headings about them), `doc-command` (commands in their shell blocks and in steps such as "Run `x`", in order, with the alternative they belong to), `doc-need` (their prerequisites), `doc-env` (variables they list), `doc-pipeline` (the CI workflows a release document names), `tool-version`, `env-example` |
| `entities` | *.sql, schema.prisma, source files | `entity` (tables, ORM models, collections), `entity-drop` (a table a later migration removes), `entity-ref` (foreign keys: SQL, Prisma, Drizzle, SQLAlchemy, Django) |
| `hygiene` | source and configuration files, Dockerfile, compose, Kubernetes YAML, key files (lockfiles and minified files skipped) | `risk`: credentials, privileged containers, published data store ports, root images, unpinned images, missing resource limits. The rules are in `references/model.md` → Risks |

## Frameworks and clients recognised

| Area | Recognised |
|---|---|
| HTTP servers | Express, Fastify, Koa, hapi, NestJS, Hono, Next.js API routes, route handlers, App Router pages and Server Actions, FastAPI, Flask, Django (urls.py), Starlette, Spring MVC/WebFlux, JAX-RS, Ktor, Gin/Echo/Fiber/chi/gorilla, net/http, ASP.NET (controllers & minimal APIs), Laravel, Rails routes, Actix, Axum, gRPC (.proto), GraphQL SDL |
| Data stores | PostgreSQL, MySQL/MariaDB, MongoDB, Redis, SQLite, SQL Server, Cassandra, Elasticsearch/OpenSearch, Neo4j, DynamoDB, Memcached. ORMs: Prisma, TypeORM, Sequelize, Knex, Drizzle, SQLAlchemy, Django ORM, JPA/Hibernate, GORM, EF Core, Dapper |
| Messaging | Kafka, RabbitMQ (AMQP), SQS, SNS, EventBridge, NATS, Google Pub/Sub, Azure Service Bus, MQTT, BullMQ/Bull (Redis), MassTransit |
| HTTP clients | fetch, axios, got, ky, requests, httpx, aiohttp, Go net/http, RestTemplate, WebClient, OpenFeign, HttpClient (.NET), Faraday/HTTParty, reqwest |
| SaaS SDKs | Stripe, Twilio, SendGrid, OpenAI, Anthropic, Slack, Sentry, Auth0, Clerk, Algolia, Firebase, Supabase, Mailgun, PostHog… |
| Infrastructure | Docker, Docker Compose, Kubernetes, Helm, Terraform (AWS/GCP/Azure resource families), Serverless Framework, GitHub Actions, GitLab CI, Jenkins, Azure Pipelines, Bitbucket, CircleCI, NGINX |

**Monorepo project files.**
- Nx `project.json` (only when it has `projectType`, `targets`, `sourceRoot` or an Nx `$schema`) makes a unit; `implicitDependencies` are its dependencies, and `projectType: library` makes it a library.
- A Bazel `BUILD` file makes a unit only when it declares a deployable target (`*_binary`, `*_image`, `oci_image`, `container_image`…); `//path` labels become project dependencies. Library-only packages stay part of the unit that encloses them, so a Bazel repository does not explode into one unit per package.

**What is not scanned.** The walker honours `.gitignore`, skips build output, dependencies, virtualenvs (any folder with `pyvenv.cfg`), coding-agent folders, and test, fixture and example folders (`tests/`, `__tests__/`, `fixtures/`, `testdata/`, `examples/`…). The last group is listed in `limitations` and can be included with `"scanTestDirs": true` in `config.json`.

Languages with partial coverage (manifests and routes, but fewer clients): Ruby, PHP, Rust, Elixir. The model reports these as a limitation so the analyst knows to look deeper.

## How the Analyzer turns facts into architecture

- **Units.** One unit per directory that holds a manifest. A workspace root that holds nothing but sub-packages is not a component. Kind:
  - `application` when it is a full-stack Next.js, Nuxt or SvelteKit project (interface and server code in one unit);
  - `frontend` when it has a UI framework;
  - `service` when it has a server framework, routes or a message consumer;
  - `library` when another unit imports it;
  - `application` otherwise.
- **Modules.** The first directory level below the unit's common source prefix (e.g. `src/`, or `src/main/java/com/acme/orders/`). Requires ≥ 2 such directories. A folder that only holds the source tree (`src/`) is looked through. A module with more than 15 source files is split again into its subfolders that hold at least 3, up to 3 levels deep; the map opens them on demand. Imports made by test files do not count. The layer comes from naming conventions and is marked as such.
- **Runtime targets** are resolved through declared hosts: compose service names, Kubernetes Service names (mapped by selector), Helm dependencies, Terraform resource names. The value of an environment variable is read from the compose service that *builds* the unit, from `.env*` files in the unit's directory, or from Kubernetes manifests whose image matches the unit (that last one is inferred).
- **Routes or requests.** In JavaScript, a verb call becomes an endpoint when its receiver is created by a server framework (`express()`, `Router()`, `fastify()`, `new Hono()`…) or typed as one, here or in the file it is imported from. It becomes an API call (`calls` of the unit) when the receiver is an HTTP client or comes from a file that sends requests. When nothing proves either: a framework-like name with a handler, in a unit that depends on a server framework, is an endpoint; a client-like name (`api`, `client`, `http`) is a call, marked `inferred`; anything else is left out.
- **gRPC.** Generated stubs carry the name of the service, so creating one or registering an implementation is proof. Only services that a `.proto` of the repository declares count. An RPC belongs to the unit that registers its service, not to every unit that keeps a copy of the `.proto`; with one server the call is `confirmed`, with several it is `inferred`. The result is `contracts` in the model.
- **Route prefixes** follow the routers that mount each other, across files and through local ones (`const api = Router().use(tags)`, `.use('/api', api)`).
- **First run** quotes the README, and the development guide when there is one. A command that names a script no package.json has is marked. Cleaning up (`down`, `delete`, `db:drop`) is left out.
- **Managed data stores.** A database URL whose host is outside the repository gives a data store, not an external API; pooled and direct hosts of one provider are one store.
- **Key files** are ranked by how many files import them, then by being an entry point.
- **Environment variables** list where the unit's code reads each one and which files set it. Beside the read, `required` says whether the code stops without it (`true`) or has a fallback (`false`); when neither is visible, it is absent. Names checked by a schema over the whole environment (`z.object({ API_URL: … })`) are read, with the prefix the file strips.
- **Tests are never part of the design**, but `query impact` reads their imports to say which ones reach a file. Go, Java and C# imports name a package, not a file: there it lists the tests of the same package or project and says so.
- **Fallbacks are explicit.**
  - Exactly one instance of the engine → `inferred`, with a rationale.
  - None or several → an `unresolved:` component (`unverified`) plus an `unknowns` entry.

## Adding a detector

```js
// scripts/lib/detectors/my-detector.mjs
export default {
  id: 'my-detector',
  match: (rel, lang) => rel.endsWith('.thing'),
  detect(ctx) {
    // ctx: { root, rel, dir, lang, text, lines, code (comments stripped), fileSet, ev(lineIndex, extractor) }
    const out = [];
    ctx.code.forEach((l, i) => {
      const m = l.match(/connect\("([^"]+)"\)/);
      if (m) out.push({ type: 'endpoint-literal', endpoint: { scheme: 'tcp', host: m[1] }, tech: 'Thing', file: ctx.rel, dir: ctx.dir, evidence: [ctx.ev(i, 'my-detector')] });
    });
    return out;
  },
};
```

Then:
1. Register it in `scripts/lib/scanner.mjs` (`DETECTORS`).
2. Teach `analyzer.mjs` about any new fact type.
3. Add a fixture and a test under `tests/`, with at least one **negative** assertion: what must *not* be detected.

Catalog-only extensions (a new library, image or Terraform type) go in `scripts/lib/catalog.mjs` and need no new code.

## Adding a risk rule

1. Add the rule to `scripts/lib/risk-rules.mjs`: an id (`SEC-`, `ARCH-`, `OPS-`), a fixed severity, a category, a title, `why` and `fix`.
2. Detect it where its evidence lives: in `detectors/hygiene.mjs` when one file proves it (emit a `risk` fact), or in `risks.mjs` when it needs the validated graph.
3. Add it to the catalog table in `references/model.md`, with a test that shows what it finds and what it must leave alone.

A rule earns a place when it is a fact anyone can check from the cited lines. A rule that needs judgement ("this service is too big") belongs to the analyst, as an `AGENT-…` risk with its reasoning.
