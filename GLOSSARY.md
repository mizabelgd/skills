# mizabelgd skills

A collection of agent skills in the open Agent Skills format. A skill is a folder with a `SKILL.md`, installed through `npx skills`, the Claude Code plugin or `gemini skills install`. The terms below are used across the skills, their docs and their issues. Use them as defined here.

## Language

### The collection

**Skill**:
A folder under `skills/<category>/` with a `SKILL.md` whose frontmatter `name` matches the folder. It holds only what an agent needs at run time: `scripts/`, `references/`, `assets/`, `schema/`.
_Avoid_: plugin (that is the bundle), command, tool

**Category**:
The folder that groups skills by purpose and status: `engineering`, `in-progress`, `misc`, `deprecated`.
_Avoid_: bucket, section

**Promoted skill**:
A skill listed in `.claude-plugin/plugin.json` and the README catalog. Only skills outside `in-progress`, `misc` and `deprecated` are promoted.
_Avoid_: released skill, public skill

**Plugin**:
The Claude Code bundle `mizabelgd-skills`. It contains every **Promoted skill** plus the subagents in `agents/`.
_Avoid_: package, extension

### Archimaps

**Model**:
`.archimaps/model.json`: the validated, technology-independent description of a system, made of **Components**, **Relations**, **Flows**, **Unknowns** and limitations. It is generated, and nobody edits it by hand.
_Avoid_: graph, diagram, map (the map is one rendering of the model)

**Map**:
`.archimaps/index.html`: the offline, interactive rendering of the **Model**, with four **Perspectives**.
_Avoid_: diagram, dashboard

**Overview**:
`.archimaps/architecture.md`: a short, deterministic summary of the **Model** for agents and newcomers.
_Avoid_: summary file, docs

**Perspective**:
One of the **Map**'s four views: System Map, Service Map, Data Flow, Infrastructure Map. In the CLI they are called `system`, `service`, `dataflow` and `infra`.
_Avoid_: tab, layer (a layer is a module property)

**Component**:
A thing in the system: a **Unit**, a module, a data store, a topic or queue, an external API, a gateway, a container, an environment, a pipeline. Every component has a stable id with a kind prefix (`app:`, `mod:`, `ext:`…).
_Avoid_: node (that is the map's drawing of it), resource

**Unit**:
A buildable part of the system, found from a manifest: an application, service, frontend, library or function. **Modules** live inside units.
_Avoid_: project, package, app (except in ids)

**Relation**:
A directed edge between two **Components**, with a kind: `code-dependency`, `runtime-call`, `async-message`, `deployment` or `config`. Each relation carries a **Confidence** and **Evidence**.
_Avoid_: link, connection, dependency (unless the kind is `code-dependency`)

**Evidence**:
A `{file, line, snippet}` citation that proves a **Component** or **Relation**. The **Validation Engine** checks it against the source.
_Avoid_: source, reference, proof

**Confidence**:
How well an item is proven. `confirmed` means direct **Evidence**. `inferred` means a heuristic connected the dots, and it requires a **Rationale**. `unverified` means referenced, but the target could not be resolved. `declared` means stated by a human in `config.json`.
_Avoid_: certainty, score, accuracy

**Rationale**:
The written reason an item is `inferred` or `unverified`. Without one, `inferred` is downgraded.
_Avoid_: justification, note

**Flow**:
A named, ordered list of existing **Relation** ids, such as "Checkout". Its **Confidence** is capped by its weakest step.
_Avoid_: path (a path is a query result), journey, scenario

**Path**:
A result of `query path A B`: a chain of runtime **Relations** from A to B, checked against gateway routes. It shows reachability built from evidenced hops, not observed traffic.
_Avoid_: flow, trace

**Endpoint**:
An interface a **Unit** exposes (`POST /api/orders`), with the **Evidence** of where it is handled. `query endpoint` and the **Map** answer who calls it, matched on recorded request paths, and what it triggers, which is always `inferred` from the files the handler's imports reach. The **Map** lists endpoints, pages and Server Actions as *requests*.
_Avoid_: route (a route is what a gateway forwards), handler (the code behind it)

**Walkthrough**:
The **Map**'s step-by-step view of a **Flow**, a **Path** or the requests to an **Endpoint**: the current step is highlighted in a sequence diagram or on the **Perspective**, with its **Evidence**.
_Avoid_: tour, trace, playback

**Use case**:
What the code does when something happens ("Borrow a tool"): ordered steps chosen by the **Analyst**, each at the file and line where it happens. It runs inside **Units**, across modules.
_Avoid_: flow (a flow orders **Relations** between **Components**), call graph, scenario

**Area**:
A business area: files that serve one part of the product, grouped by the **Analyst** across folders. Which files, and the imports between areas, are read from the code.
_Avoid_: domain, feature, module (a module is a folder)

**Rule**:
Something the code enforces and a developer could break, such as a limit or an order of checks, with its **Evidence**.
_Avoid_: forbid rule (a relation the team forbids), policy

**Caution**:
What bites someone who changes a **Component**: a hidden coupling, an uncovered race.
_Avoid_: warning (validation prints those), risk (a **Risk** is a problem with a **Severity**)

**Lifecycle**:
The states of an entity and what moves it between them.
_Avoid_: state machine, workflow

**Guide**:
The part of the **Model** that says how to read the repository: overview, concepts, decisions, where to change what, what to read first. The **Map** opens it beside the diagram.
_Avoid_: tour, docs, README

**Unknown**:
A question the analysis could not answer, recorded with the **Evidence** that raised it.
_Avoid_: gap, TODO, error

**Base model**:
`.archimaps/cache/model.base.json`: what the deterministic scanner and analyzer produce, before the **Overlay** and declarations are merged.
_Avoid_: raw model, draft

**Overlay**:
`.archimaps/analysis.json`: what the **Analyst** adds or corrects (guide, areas, rules, use cases, lifecycles, responsibilities, missed items, flows, suppressions, unknowns). It never edits the **Base model** directly.
_Avoid_: patch, annotations file

**Analyst**:
The agent that does the semantic pass and writes the **Overlay**: the `archimaps-analyst` subagent, a general-purpose subagent, or the main agent.
_Avoid_: reviewer, LLM pass

**Declaration**:
A **Component** or **Relation** that a human states in `.archimaps/config.json` under `declare`, for things that exist but are not in the code. It always has **Confidence** `declared`, and anything discovered wins over it.
_Avoid_: manual entry, override

**Detector**:
A function of the Discovery Engine that turns a file into facts with **Evidence**. A detector draws no conclusions; the analyzer does that.
_Avoid_: parser, scanner (the scanner runs the detectors)

**Validation Engine**:
The step that checks every piece of **Evidence** against the source, and downgrades or rejects what it cannot prove. Every outcome is listed, and nothing is dropped silently.
_Avoid_: linter, verifier

**Seal**:
The `seal` command. It puts the **Overlay**'s **Evidence** into canonical form, and records the hashes and file lists the overlay was based on.
_Avoid_: save, commit, lock

**Stale**:
Describes an **Overlay** item whose cited files changed, or whose **Unit** gained or lost files, since the last **Seal**.
_Avoid_: dirty; "out of date" means something else (see **Out of date**)

**Drift**:
A difference between the committed **Model** and a fresh rebuild. `check` fails on it.
_Avoid_: diff, regression

**Provenance**:
The commit each root was at when the **Model** was built, with its commit date and the number of uncommitted files (`model.source`). The **Map** and the **Overview** show it.
_Avoid_: build time, timestamp (the build time is never recorded)

**Out of date**:
The verdict of `status` when the **Model** has **Drift**, or when the **Map** or the **Overview** was not rendered from the current **Model**. Its opposite is "up to date".
_Avoid_: stale (reserved for **Overlay** items), current (fine in prose)

**Forbid rule**:
A relation the team forbids, written in `config.json` under `forbid`. `check` fails when one is violated.
_Avoid_: policy, constraint, lint rule

**API call**:
A request a **Unit** sends to a server that the line does not name: through a wrapper, a relative URL or a base URL from the environment. Listed by the file that sends it (`query calls`). A call to a named host is a **Relation**.
_Avoid_: endpoint (an endpoint is what a unit exposes), outbound route

**Workflow**:
How the repository says it is run, tested and shipped: commands, the first run as the README gives it, test folders and runners, what CI runs, pipelines and the documentation headings about them. Read, never executed.
_Avoid_: scripts, CI (a pipeline is one part of it)

**Contract**:
A gRPC service declared in a `.proto` file, with the **Units** that register it and the ones that call it.
_Avoid_: interface, API definition

**Impact**:
The result of `query impact`: the changed **Units**, their runtime dependents and the **Flows** they take part in, plus the files, tests, screens, requests, **Areas** and **Use cases** that reach the changed files, or the changed functions in them, through imports.
_Avoid_: blast radius (fine in prose, not as a term), affected list

**Risk**:
An engineering problem the **Model** records: a security hole, an architectural break, a reliability or operations weakness, or a maintainability cost. It has a **Severity**, a rule id, and **Evidence** or the **Relations** it was derived from. It comes from a **Detector**, from the graph after validation, or from the **Analyst** (`AGENT-…` rules).
_Avoid_: issue, finding, vulnerability (a risk is not proof of an exploit), smell

**Severity**:
How bad a **Risk** is: `critical`, `high`, `medium` or `low`. Catalog rules have a fixed severity. `check --fail-on <severity>` fails on open risks at that level or worse.
_Avoid_: priority, criticality, level

**Accepted risk**:
A **Risk** a human accepted on purpose in `config.json` under `accept`, with a reason. It stays in the **Model** and the **Map**, but is not counted as open.
_Avoid_: ignored, waived, suppressed (only the **Analyst** suppresses, and only false positives)

## Relationships

- A **Category** holds many **Skills**. The **Plugin** bundles every **Promoted skill**.
- A **Model** holds many **Components**, **Relations**, **Flows** and **Unknowns**. The **Map** and the **Overview** are both rendered from it.
- The **Model** is the **Base model**, plus the **Overlay**, plus the **Declarations**, after the **Validation Engine** has run.
- A **Unit** contains modules. A **Relation** connects two **Components**. A **Flow** orders existing **Relations**. A **Path** is computed from **Relations** and is never stored.
- Every **Component** and **Relation** has one **Confidence**. `confirmed` needs **Evidence**, and `inferred` needs a **Rationale**.
- **Detectors** produce facts, the analyzer turns facts into the **Base model**, and the **Analyst** writes the **Overlay**.
- **Seal** records what the **Overlay** was based on, so `stale` can tell which items are **Stale**. `check` compares the committed **Model** with a rebuild to find **Drift** and broken **Forbid rules**.
- A **Risk** names the **Components** it affects. The **Analyst** may add risks or suppress false ones; only a human makes an **Accepted risk**.
- `status` reports the **Model** as **Out of date** on **Drift**, or when the **Map** or **Overview** no longer matches it; it reports **Stale** **Overlay** items and the **Provenance** as context, without failing on them.

## Flagged ambiguities

- **"Dependency"** can mean a `code-dependency` **Relation**, a library in a manifest, or what `query dependencies` returns, which covers runtime relations by default. Resolved: in prose, say "imports" for code, "library" for manifests, and "runtime dependency" for calls and messages.
- **"Flow"** vs **"Path"**. Resolved: a flow is named and stored by the **Analyst** or scanner, while a path is computed on demand by a query.
- **"Flow"** vs **"Use case"**. Resolved: a flow connects components (service to topic to service); a use case follows the code inside them, line by line.
- **"Map"** sometimes means the whole output. Resolved: the **Map** is `index.html` only. Use **Model** for the data and **Overview** for `architecture.md`.
- **"Risk"** vs **"Unknown"** vs **"Forbid rule"**. Resolved: an **Unknown** is a gap in what the analysis knows; a **Risk** is a problem in the system that the **Evidence** shows; a broken **Forbid rule** is a relation the team itself ruled out. A broken rule is not a **Risk** unless the catalog also has it.
- **"Declared"** vs **"discovered"**. Resolved: `declared` is a **Confidence** reserved for human **Declarations**. The **Analyst** never uses it.
