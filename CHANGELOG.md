# mizabelgd-skills

## 0.1.0

First public release, with one skill: **archimaps**.

### Minor Changes

- **archimaps:** discovers a repository's architecture from evidence: manifests, routes, clients, imports, Docker/Compose, Kubernetes, Helm, Terraform, Serverless and CI. It works in any language. Every component and relation cites a file and line, or is marked `inferred` (with a rationale) or `unverified`. Units can come from Nx `project.json` files, and from Bazel packages that declare a deployable target.
- **archimaps:** a hybrid pipeline. Deterministic scanner and analyzer → optional analyst overlay (`analysis.json`, written by the `archimaps-analyst` subagent or any agent) → Validation Engine (rules E1–E3, C1–C3, R1–R2, P1, D1, F1, K1–K2) → `model.json`, a technology-independent model with a JSON Schema.
- **archimaps:** an offline, single-file interactive map (`index.html`) with four perspectives: System Map, Service Map, Data Flow and Infrastructure Map. It has search, filters, drill-down, an evidence panel, a Ledger of validation results, light and dark themes, and deep links. Lines follow the routes ELK computes, around the cards; calls between services are laid out along the call chain. The legend, in a bar under the map, describes only what the current view draws: line style means confidence only, and colour and arrowhead mean the relation kind.
- **archimaps:** walkthroughs in the map. A flow, a runtime path between two components (**Find path**) or the requests to an endpoint can be stepped through on the map or as a sequence diagram, with each step's data description and evidence. A component also offers **Impact** (runtime dependents, two hops, and its flows) and **Isolate** (its neighbourhood alone).
- **archimaps:** code in the map. Every evidence location shows a few redacted lines around the cited one (`codeContext` in `config.json`; never from `.env`, key or certificate files), and file paths open at that line in VS Code, Cursor, Windsurf, Zed or a JetBrains IDE when the map is opened from disk. `open --flow <id> --editor <name>`.
- **archimaps:** risks, each with a severity (`critical`, `high`, `medium`, `low`) and the evidence that proves it.
  - **Detectors** find credentials committed to the repository (known token formats, passwords in connection strings, secret-named keys set to literals), privileged containers and Docker-socket mounts, data store ports published on every interface, images that run as root or have no pinned version, and Kubernetes containers without resource limits.
  - **The graph** shows frontends that talk to a database, data stores shared by several units, synchronous call cycles, import cycles, long synchronous chains, external APIs called over plain HTTP, wide fan-out and targets configured only at deploy time.
  - **The analyst** adds what only the code shows, such as a route without authentication or a total taken from the client, in `analysis.json` → `risks`. These risks are validated like everything else (rules K1–K2).

  Risks appear in `query risks [component] [--min <severity>]`, in `architecture.md` and in the `brief`. In the map, a shield button opens a filterable list (**R**). Each risk shows why it matters, how to fix it and its code, and can be walked through on the map. Cards carry the worst open severity. Humans accept a known risk in `config.json` → `accept`, with a reason. `check --fail-on <severity>` fails CI on open risks. The map never embeds the lines around a leaked credential.
- **archimaps:** `.archimaps/architecture.md`, a deterministic overview of about 1–2k tokens that agents can load at the start of a session instead of re-reading the code.
- **archimaps:** deterministic queries that agree with the map (the map runs the same graph code, `assets/viewer/graph.js`):
  - `summary`, `communication`, `flows`, `show`, `find`, `unknowns`, `validation`;
  - `dependents` / `dependencies`, which default to runtime relations and follow async messages along the data;
  - `path`, which checks that a request matches the route a gateway forwards;
  - `endpoint`, which lists a unit's endpoints, and for one says who calls it (matched on the request path, through gateways) and what it triggers (inferred from the handler's file and imports);
  - `where <file>`;
  - `impact`, for uncommitted changes, `--diff <ref>` or a list of files.

  Text output is compact. `--json` is trimmed by default (`--full`, `--fields`). Queries warn when cited files changed since the build.
- **archimaps:** data entities (tables, ORM models, collections) from SQL migrations, Prisma, Django, SQLAlchemy, TypeORM, Sequelize, Mongoose, Drizzle, JPA, EF Core, GORM, ActiveRecord and Laravel.
- **archimaps:** incremental updates. `seal` stores evidence in canonical form and records what the overlay was based on. `stale` reports:
  - changed cited files;
  - units that gained or lost files;
  - orphan or unevidenced annotations;
  - new components.

  `build` reports a changelog of the architecture.
- **archimaps:** provenance and freshness. `model.json` records the commit each root was built from, with its commit date (`source`), never the build time, so rebuilds stay byte-identical. The map's Model panel and the top of `architecture.md` show it. `index.html` embeds a fingerprint of the model it was rendered from. `status` says whether everything is up to date: it rescans in memory, compares with `model.json`, checks that `index.html` and `architecture.md` match it, and exits 1 if not. It warns about changed cited files, a stale overlay and another Archimaps version.
- **archimaps:** team workflow. `check` fails CI on drift from the committed model or on a broken `forbid` rule. `references/model.md` has a GitHub Actions example that gates pull requests on `status` and `check --rules-only`. `export` produces Mermaid (four perspectives) and Structurizr DSL (C4).
- **archimaps:** multi-repository systems. `run . ../billing ../infra` maps several roots, which are linked only by explicit evidence.
- **archimaps:** safe defaults:
  - secrets are redacted from every snippet;
  - comments and docs never produce facts;
  - `.gitignore` is honoured;
  - build output, dependencies, virtualenvs, coding-agent folders and test/fixture/example folders are skipped (`"scanTestDirs": true` includes the test, fixture and example folders);
  - there is no install step: Node ≥ 18, with vendored dependencies and their licenses.
