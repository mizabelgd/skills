# The Archimaps architecture model

`model.json` is a technology-independent description of a software system. It does not depend on the viewer. Any renderer (Structurizr, Backstage, a graph database, an LLM) can consume it. The formal definition is `schema/archimaps.schema.json` (JSON Schema draft-07).

## Top level

| Field | Content |
|---|---|
| `schemaVersion` | `"1.0"` |
| `project` | `{ name, description?, roots: [{ id, path }] }`. Paths are relative to the directory that holds `.archimaps/`. |
| `components[]` | Things: units, modules, stores, topics, external APIs, containers, environments… |
| `relations[]` | Directed edges between components, each with a kind, a confidence and evidence. |
| `flows[]` | Named, ordered sequences of relation ids. |
| `guide` | How to read this repository: `overview`, `perspectives`, `concepts[]`, `decisions[]`, `changes[]`, `readFirst[]`. See [Implementation level](#implementation-level). |
| `useCases[]` | What the code does when something happens, step by step, each step at a file:line. |
| `lifecycles[]` | The states of an entity and what moves it between them. |
| `unknowns[]` | Questions the analysis could not answer, with the evidence that raised them. |
| `risks[]` | Engineering risks (security, architecture, reliability, operations, maintainability), worst first, each with a severity and its evidence. See [Risks](#risks). |
| `limitations[]` | What the analysis could not cover (missing manifests, unsupported languages, dynamic behaviour). |
| `validation` | What the Validation Engine rejected, downgraded, relocated or dropped, plus a per-confidence count. |
| `changelog` | The difference from the previous `model.json` (added, removed and changed ids). |
| `sourceHashes` | A hash of each file used as evidence (for staleness checks). |
| `generator` | Tool version, and whether an analyst overlay and declarations were merged. |
| `source` | Git provenance per root at build time: `[{ root, commit, committedAt, uncommitted }]`. `committedAt` is the commit date, never the build time, so rebuilds stay byte-identical. `uncommitted` counts changed or untracked files outside `.archimaps/`. Absent outside git. |

## Components

```json
{
  "id": "app:shop/services/orders",
  "name": "orders",
  "kind": "service",
  "parent": "repo:shop",
  "layer": "interface",
  "tech": ["Express", "Kafka", "PostgreSQL"],
  "responsibilities": "Owns the order lifecycle…",
  "confidence": "confirmed",
  "rationale": "(required when inferred)",
  "origin": "scanner | analyst | declared",
  "evidence": [{ "root": "shop", "file": "services/orders/package.json", "line": 2, "snippet": "\"name\": \"@shop/orders\",", "extractor": "scanner:manifests" }],
  "interfaces": [{ "type": "http", "method": "POST", "path": "/api/orders", "evidence": [ … ] }],
  "dependencies": [{ "name": "kafkajs", "version": "^2.2.4", "category": "messaging", "tech": "Kafka", "evidence": { … } }],
  "entities": [{ "name": "orders", "tech": "SQL", "style": "table", "evidence": [ … ] }],
  "properties": { "path": "services/orders", "classification": "Classified as service: depends on server framework Express.", "entryPoint": true,
    "keyFiles": [{ "file": "services/orders/src/db.js", "importedBy": 3 }] },
  "rules": [{ "text": "…", "evidence": [ … ] }],
  "cautions": [{ "text": "…", "importance": "high", "evidence": [ … ] }],
  "env": [{ "name": "DATABASE_URL", "purpose": "…", "ifMissing": "…", "required": true, "setIn": ["compose service orders"], "reads": [ … ] }]
}
```

**Kinds:**
- `system`, `repo`
- `application`, `service`, `frontend`, `library`, `module`, `area`
- `database`, `cache`, `queue`, `topic`, `storage`
- `external-api`, `gateway`
- `container`, `cluster`, `function`, `job`, `environment`, `pipeline`
- `unknown`

`entities` lists the tables, ORM models and collections a unit declares (SQL migrations, Prisma, Django, SQLAlchemy, TypeORM, Sequelize, Mongoose, Drizzle, JPA, EF Core, GORM, ActiveRecord, Laravel). `references[]` holds the foreign keys (`{ to, field?, evidence }`), from SQL, Prisma, Drizzle, SQLAlchemy and Django. Entities are also copied onto a data store when the unit has exactly one link to a store of that kind; `properties.entitiesSource` then says so (`inferred: …`).

`interfaces[].type` is `http`, `grpc`, `graphql`…, `page` (a page of a web framework) or `action` (a Server Action). `interfaces[].trace` is written by the scanner, not the analyst: `hops[]` (`from`, `to`, `files`, `evidence`) are the modules the handler reaches through the imports it uses, and `files` all the files reached. It is inferred: it says who can take part, not the order of calls. On a `code-dependency`, `count` is the number of import statements.

`parent` expresses containment: a module inside its unit or inside a larger module, an area inside its unit, a topic inside its broker, a container inside its environment. It is never used to express communication.

**Id prefixes** are stable across runs:

| Prefix | Used for |
|---|---|
| `app:` | units |
| `mod:` | modules |
| `area:` | business areas |
| `ctr:` | compose containers |
| `wl:` | Kubernetes workloads |
| `tf:` | Terraform resources |
| `fn:` | serverless functions |
| `ext:` | external APIs |
| `topic:` / `queue:` | destinations |
| `env:` | environments |
| `ci:` | pipelines |
| `unresolved:` | targets that could not be determined |

## Implementation level

What the analyst explains about the code beyond boxes and arrows. The formats, with examples, are in `references/analyst-guide.md`.

- **Area** (`kind: "area"`): files that serve one part of the product, across folders. The grouping is the analyst's (`inferred`); `properties.members` and the imports between areas are read from the code. A file belongs to one area.
- **Rules and cautions** (on any component): what the code enforces, and what bites someone who changes it. `importance` (`high`, `normal`, `low`) orders them everywhere; `architecture.md` always lists the `high` ones.
- **Use case** (`usecase:…`): `trigger`, `description` and ordered `steps[]` of `{ title, detail?, component?, evidence }`. A step's component comes from its file. A use case is a reading path chosen by the analyst, not a call graph.
- **Lifecycle** (`lifecycle:…`): `states[]` (the first is the initial one) and `transitions[]` of `{ from, to, trigger?, evidence }`.
- **Guide**: every concept, decision, change and reading entry has evidence. `overview` and `perspectives` are prose.

`build` prints `explained`: how many units and modules have responsibilities, and which parts of the guide are `missing`.

Evidence can have an `endLine`: the map then shows and highlights the whole range (up to 40 lines).

In a `.env` file, evidence keeps the variable's name only, never its value. A managed data store whose host comes from an uncommitted `.env` is named after its provider or engine, not its host.

## Relations

```json
{
  "id": "runtime-call:app:shop/services/orders->database:shop/compose/orders-db",
  "from": "app:shop/services/orders",
  "to": "database:shop/compose/orders-db",
  "kind": "runtime-call",
  "protocol": "PostgreSQL",
  "mode": "sync",
  "labels": ["DATABASE_URL"],
  "confidence": "confirmed",
  "evidence": [ "<the pg import>", "<the compose DATABASE_URL line>", "<the process.env.DATABASE_URL read>" ]
}
```

| kind | Meaning | Not to be confused with |
|---|---|---|
| `code-dependency` | Source imports / links | Runtime traffic |
| `runtime-call` | Synchronous network/driver communication | A dependency in a manifest |
| `async-message` | Publish/consume through a topic or queue (producer → topic → consumer) | Direct calls |
| `deployment` | Runs / packages / starts-after | Communication |
| `config` | Configured to reach (env var, config file) | Proof that traffic happens |

## Confidence

| Level | Meaning | Visual |
|---|---|---|
| `confirmed` | Direct evidence. A runtime call is confirmed when the code uses a client **and** the configuration it reads points at a known component, or when a literal URL/topic is in the code. | solid line |
| `inferred` | A heuristic connected the dots. Always carries a `rationale` (e.g. *"only PostgreSQL instance found; no configuration ties them"*, *"relative URL /api/books matches route GET /api/books"*). | dashed line |
| `unverified` | Something is referenced, but its target cannot be resolved statically (env var without value, dynamic topic name). The target appears as an `unresolved:` component. | dotted, faded |
| `declared` | Stated by a human in `config.json`. Not discovered. | double border, blue |

## Validation rules

| Rule | What happens |
|---|---|
| E1 | Evidence file must exist under its root. Otherwise the evidence is dropped. |
| E2 | The snippet must match the cited line within ±3 lines. A match nearby relocates the evidence; no match drops it. |
| E3 | All snippets are re-redacted (credentials in URLs, tokens, `password=`…). |
| C1 | `confirmed` without valid evidence becomes `inferred` if a rationale exists. Otherwise the item is rejected. |
| C2 | `inferred` without a rationale becomes `unverified`. |
| C3 | Only `config.json` may produce `declared` items. |
| R1 | Relations must point to existing components. Otherwise they are rejected. |
| R2 | A `runtime-call` / `async-message` whose only evidence is import lines is downgraded one level. |
| P1 | Parents must exist and be acyclic. |
| D1 | Duplicate ids are rejected. |
| F1 | Flow steps must be existing relations. A flow's confidence is capped by its weakest step. |
| G1 | A rule, caution, concept, decision, change or reading entry needs text and valid evidence. Otherwise it is rejected. |
| U1 | A use-case step without valid evidence is dropped, and the use case is capped at `inferred`. With fewer than two steps left, it is rejected. |
| U2 | A step whose file no import path ties to any other step of its unit gets a warning (JavaScript and Python). |
| A1 | A business area must match at least one source file. Otherwise it is rejected; a pattern that matches nothing gives a warning. |
| L1 | A transition needs evidence and two listed states. A lifecycle with none left is rejected. |
| K1 | A risk needs a title and one of the four severities. Otherwise it is rejected. |
| K2 | A scanner or analyst risk needs at least one valid evidence entry, or it is rejected. Component ids that do not exist are dropped from it (with a warning). |

Nothing is removed silently: every outcome is listed in `validation` and shown in the map's **Ledger**.

## Risks

```json
{
  "id": "SEC-SECRET-LITERAL:shop/docker-compose.yml:22",
  "rule": "SEC-SECRET-LITERAL",
  "severity": "high",
  "category": "security",
  "title": "Password or secret written in a versioned file",
  "detail": "Password embedded in a postgres:// connection string.",
  "why": "…", "fix": "…",
  "components": ["ctr:shop/compose/orders", "app:shop/services/orders"],
  "relations": [],
  "confidence": "confirmed",
  "origin": "scanner",
  "evidence": [{ "root": "shop", "file": "docker-compose.yml", "line": 22, "snippet": "DATABASE_URL: postgres://***:***@orders-db:5432/orders" }],
  "accepted": { "reason": "(only when config.json accepts it)" }
}
```

A risk is a claim like any other: it cites the lines that prove it, or the relations it was derived from. Snippets are redacted, and the map never shows the lines around a leaked secret.

**Severity**, from worst:

| Severity | Meaning |
|---|---|
| `critical` | Exploitable as it stands, or a live credential exposed. |
| `high` | A likely security hole, or an architectural break that is costly to undo. |
| `medium` | A weakness that needs a specific condition to hurt, or that slows every change. |
| `low` | Hygiene: worth fixing when the code is touched. |

**Where risks come from:**
- **One file** (`scanner:hygiene:*`): credentials, container and Kubernetes settings. They are found during `run`.
- **The graph**: derived from validated relations during `build`, so analyst relations and declarations count.
- **The analyst** (`analysis.json` → `risks`): what only reading the code shows, such as a route without authentication or a total taken from the client. See `references/analyst-guide.md`.

**Catalog.** A catalog rule always has the severity below. Analyst risks with any other rule are named `AGENT-…` and carry their own severity.

| Rule | Severity | Finds |
|---|---|---|
| `SEC-SECRET-TOKEN` | critical | A value with the shape of a real credential (AWS key, GitHub/Slack/Stripe/Google token, JWT, private key), even in a comment |
| `SEC-SECRET-LITERAL` | high | A password in a connection string, or a secret-named key (`password`, `api_key`, `token`…) set to a literal. Placeholders (`${VAR}`, `<…>`, `changeme`), environment reads and references (`var.x`, `secrets.X`) do not count, nor do labels in translation files, `id-token: write`, `credentials: 'include'` and package.json entries |
| `SEC-PRIVILEGED-CONTAINER` | high | `privileged`, host network/PID/IPC, or a mounted Docker socket (compose, Kubernetes) |
| `SEC-PLAINTEXT-EXTERNAL` | high | A call to an external API at an `http://` URL (local and private hosts excluded) |
| `ARCH-FRONTEND-DATASTORE` | high | A frontend with a runtime call to a database or cache |
| `ARCH-SYNC-CYCLE` | high | Components that call each other synchronously in a loop (calls through a topic do not count) |
| `ARCH-SHARED-DATASTORE` | medium | One database used directly by two or more deployable units |
| `ARCH-CODE-CYCLE` | medium | An import cycle between modules of one unit, or between units. Imports of types alone (`import type`) do not count |
| `ARCH-LONG-SYNC-CHAIN` | medium | A synchronous chain through 4 or more components (gateways and telemetry collectors not counted), from a component nobody calls |
| `SEC-DATASTORE-PUBLISHED` | medium | A compose database, cache or broker with its port published on every interface |
| `SEC-CONTAINER-ROOT` | medium | A Dockerfile whose final stage sets no non-root `USER`, unless every Kubernetes workload that runs it sets `runAsNonRoot` or a non-zero `runAsUser` |
| `ARCH-WIDE-FANOUT` | low | A component that talks to 8 or more others at runtime |
| `OPS-IMAGE-UNPINNED` | low | An image with no tag or `latest`, and no digest (Dockerfile, compose, Kubernetes) |
| `OPS-NO-RESOURCE-LIMITS` | low | A Kubernetes container without `resources.limits` |
| `OPS-UNRESOLVED-TARGET` | low | A call whose target is configured only at deploy time (an `unresolved:` component) |

Relations marked `unverified` never produce a graph risk, except `OPS-UNRESOLVED-TARGET`.

Archimaps does not read function bodies for vulnerabilities (injection, unsafe deserialization…). That is the job of a code scanner such as Semgrep or CodeQL. It reports what configuration and the shape of the architecture show, plus what the analyst proved with evidence.

**Accepting a risk.** A known and deliberate risk goes in `config.json` → `accept`. It stays in the model, marked `accepted`, and is no longer counted as open or failing `check --fail-on`:

```json
"accept": [
  { "rule": "SEC-SECRET-LITERAL", "file": "docker-compose.yml", "reason": "Local development credentials; production reads DATABASE_URL from the secret store." },
  { "rule": "ARCH-SHARED-DATASTORE", "component": "database:shop/compose/orders-db", "reason": "orders and orders-worker are one deployable." },
  { "id": "AGENT-NO-AUTHENTICATION:*", "reason": "Internal network only; tracked in SEC-142." }
]
```

An entry needs a `reason` and at least one of `rule`, `id`, `component` and `file`. Each is a glob with `*`, and all the fields an entry sets must match. `build` warns about entries that match no risk, so stale acceptances get noticed. An analyst can `suppress` a scanner risk by id (with a reason) when it is a false positive. Only a human accepts a real one.

## `.archimaps/config.json` (optional, human-owned)

```json
{
  "name": "Shop Platform",
  "roots": [".", "../billing-service"],
  "exclude": ["legacy/**", "**/generated/**"],
  "include": [],
  "names": { "app:shop/services/orders": "Orders API" },
  "declare": {
    "components": [
      { "id": "ext:datadog", "name": "Datadog", "kind": "external-api", "tech": ["Datadog"], "description": "Logs and APM, injected by the platform agent." }
    ],
    "relations": [
      { "kind": "runtime-call", "from": "app:shop/services/orders", "to": "ext:datadog", "protocol": "HTTPS", "labels": ["APM agent"] }
    ]
  }
}
```

Declared items never override discovered ones. When the scanner later finds the same id, the discovered version wins.

Other keys:

| Key | Effect |
|---|---|
| `scanTestDirs` | `true` scans test, fixture and example folders (`tests/`, `__tests__/`, `fixtures/`, `testdata/`, `examples/`, `e2e/`, `mocks/`…). They are skipped by default, because compose, k8s and Terraform files inside them describe test set-ups, not the system. Skipped folders are listed in `limitations`. |
| `forbid` | Architecture rules checked by `archimaps check` (exit code 1) and counted by `build` (`ruleViolations`). |
| `accept` | Risks accepted on purpose, each with a reason (see [Risks](#risks)). They stay in the model and the map, marked `accepted`. |
| `codeContext` | Lines of code the map shows on each side of an evidence line (default `4`, at most `12`; `0` embeds none). Only lines whose cited line still matches the snippet are embedded, every line is redacted like the snippets, and nothing is taken from `.env`, key or certificate files. They live in `index.html` only, never in `model.json`. |

### `forbid` rules

```json
"forbid": [
  { "name": "UI never talks to data stores", "from": { "kind": "frontend" }, "to": { "kind": ["database", "cache"] } },
  { "name": "Only payments calls Stripe", "from": { "name": "orders" }, "to": { "id": "ext:stripe" } },
  { "name": "Domain does not import the HTTP layer", "from": { "layer": "domain" }, "to": { "layer": "interface" }, "kinds": ["code-dependency"] }
]
```

- A selector matches on every field it sets: `kind` and `layer` (a string or a list), `id` and `name` (globs with `*`), and `tech` (a case-insensitive substring of any technology).
- An endpoint also matches through its parents, so a module inside a frontend matches `{ "kind": "frontend" }`.
- `kinds` defaults to `runtime-call` and `async-message`.

## Up to date? `archimaps status`

The map is an offline file, so it cannot check the code itself. Three things tell a reader how current it is:
- the map's **Model** panel and the top of `architecture.md` show the commit the model was built from (`model.source`);
- `index.html` embeds a fingerprint of the `model.json` it was rendered from (`<meta name="archimaps-model">`);
- `archimaps status` says whether the model, map and overview are up to date.

`status` rescans the code in memory and compares it with `model.json`, like `check` but without the rules. It never writes anything. It reports `outdated` (exit 1) when:
- the architecture drifted (the same comparison as `check`);
- `index.html` or `architecture.md` was not rendered from the current `model.json` (for example, after a `build --no-render`, or a hand edit).

These are warnings only (exit 0):
- cited files changed without changing the architecture, so file:line references may be off;
- the analyst overlay may be stale (same test as `stale`);
- the model was built by another Archimaps version;
- `index.html` or `architecture.md` is missing.

It also says how many commits that touch the root (outside `.archimaps/`) landed since the recorded commit. Committing the map itself does not count.

## CI: `archimaps check`

`check` rescans and rebuilds the model in memory, with the committed `analysis.json` and `config.json`, and never writes anything. It fails (exit 1) when:
- the architecture drifted from the committed `model.json` (components or relations added or removed; confidence, kind, parent, name, tech or interfaces changed). Evidence line numbers moving does not count;
- a `forbid` rule is violated;
- with `--fail-on <severity>`, an open (not accepted) risk has that severity or a worse one. `--fail-on high` fails on `critical` and `high`.

`--rules-only` skips the drift check. A typical CI step is `node <skill-dir>/scripts/archimaps.mjs check`.

To also fail when the committed `architecture.md` was not re-rendered, gate on `status` and keep `check --rules-only` for the rules. A GitHub Actions example (pin `--branch` to a release tag):

```yaml
name: Architecture map
on: [pull_request]
jobs:
  archimaps:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - name: Fetch Archimaps (outside the workspace, so it is not scanned)
        run: git clone --depth 1 --branch v0.2.0 https://github.com/mizabelgd/skills "$RUNNER_TEMP/skills"
      - name: Is the committed map current?
        run: node "$RUNNER_TEMP/skills/skills/engineering/archimaps/scripts/archimaps.mjs" status
      - name: Architecture rules and risks
        run: node "$RUNNER_TEMP/skills/skills/engineering/archimaps/scripts/archimaps.mjs" check --rules-only --fail-on high
```

Without `config.json` rules, the last step still gates on risks. Drop `--fail-on high` to gate on rules alone. With a shallow clone, `status` cannot count the commits since the build and says so; the verdict does not depend on it.

## Files in `.archimaps/`

| File | Commit? | Owner |
|---|---|---|
| `model.json` | yes (deterministic ordering, diff-friendly) | generated |
| `architecture.md` | yes (≈ 5–10k tokens, deterministic; point agents at it from `AGENTS.md`/`CLAUDE.md`) | generated |
| `index.html` | usually not: ≈ 2.5 MB, rewritten on every build. Regenerate it with `build --render-only`, or publish it as a CI artifact | generated |
| `analysis.json` | yes | analyst (Claude) |
| `config.json` | yes | humans |
| `cache/` | no (`.gitignore` is created automatically) | generated |
