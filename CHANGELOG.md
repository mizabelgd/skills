# mizabelgd-skills

## 0.2.0

### Minor Changes

- **archimaps:** explains the implementation, not only the architecture. The analyst now writes, always with file:line evidence:
  - a **guide**: overview, how to read each perspective, concepts, decisions, where to change what, what to read first;
  - **business areas** that group files across folders; the imports between them are measured from the code;
  - **use cases** followed step by step through the code, and the **lifecycles** of entities with states;
  - **rules** the code enforces, **cautions** for whoever changes it, and what each environment variable is for.

  New validation rules G1, U1, A1 and L1 check them; `seal` and `stale` track them; `build` prints what is still `missing`.
- **archimaps:** the map shows it in the existing design. The Guide opens beside the diagram (`G`). A single application unfolds into its modules in the System Map, with the number of imports on each line and the module that reaches each store or API. The Service Map switches between areas and modules, and opens nested modules. Data Flow draws use cases as lanes per module, the tables with their foreign keys, and lifecycles. Panels list rules, cautions, key files and environment variables.
- **archimaps:** modules are found recursively, so a monolith is no longer one or two boxes. Full-stack Next.js, Nuxt and SvelteKit projects are applications, not frontends. Next.js pages and Server Actions are endpoints. Foreign keys are read from SQL, Prisma, Drizzle, SQLAlchemy and Django.
- **archimaps:** requests and sequence diagrams are one click away. Data Flow lists every request beside the use cases and flows, writes first, with a filter. Each one opens as a sequence diagram, and a switch on the canvas shows it on the map. A single application opens Data Flow on its first use case. Search also finds requests, use cases and flows.
- **archimaps:** a request is traced per handler, through the files its imports reach (`interfaces[].trace`), so two endpoints of one module no longer share everything they trigger. `query endpoint` lists those files, and `open --request "POST /path"` opens the sequence.
- **archimaps:** `query usecases [term]`, `query guide`, `query env [component]` and `open --usecase <id>`. `architecture.md` and `brief` carry the new content.
- **Breaking:** **archimaps:** in `model.json`, `properties.keyFiles` is a list of `{ file, importedBy, entry? }` instead of a list of paths, and a managed database is a `database` component instead of an `external-api`. Run `archimaps run` to rebuild a committed model.

### Patch Changes

- **archimaps:** credentials in `.env` files that git ignores are no longer reported as committed. Test files and samples no longer raise secret literals, though known token formats still count.
- **archimaps:** evidence from a `.env` file keeps the variable's name only. Hosts from an uncommitted `.env` no longer reach the model or the map.
- **archimaps:** calls to a route of the same unit are no longer reported as unknown, and test imports no longer count as dependencies.
- **archimaps:** the first step of a walkthrough opened from a link no longer says "Not drawn in this perspective" when it is drawn, and a selected component is centered in the space the panel leaves.
- **archimaps:** the agent instructions save the roots of a multi-repository map in `config.json`, so an update no longer drops the other repositories. They also report what changed from `run`, not from a later `build` that finds nothing new, and say which files to commit.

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
