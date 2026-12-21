<p align="center"><img src="img/icon.svg" alt="Archimaps icon" width="128"></p>

# Archimaps

> *"Give me a place to stand, and I shall move the world."* — Archimedes of Syracuse

**Archimaps** is a skill for coding agents (Claude Code, Codex, Cursor, Gemini CLI and others). It **discovers the real architecture** of a repository and turns it into an **interactive, traceable map**.

It is not a diagram generator. Every component and relation points to the file and line that prove it. Anything inferred is marked `inferred`, with a rationale, and anything that could not be determined is listed as unknown.

![Perspectives: System Map, Service Map, Data Flow, Infrastructure](img/system-map.png)

## What it does

- **Discovery in any language**: units and modules, endpoints, data stores, queues and topics, external APIs, data entities, and where things run (Docker/Compose, Kubernetes, Helm, Terraform, serverless, CI/CD).
- **Four perspectives** in one offline HTML file: **System Map**, **Service Map** (modules and layers), **Data Flow** (with named flows) and **Infrastructure Map**.
- **Walkthroughs to follow a request**: pick a flow, a path between two components or an endpoint, and step through it on the map or as a sequence diagram. Each step shows the relation, what data it carries and the code that proves it, a few lines around the cited line, with a link that opens the file at that line in your editor.
- **Accuracy first**: confidence levels `confirmed` / `inferred` / `unverified` (plus `declared` for human statements). An import is never mistaken for a runtime call, and a Validation Engine checks every piece of evidence before the model is published.
- **A reusable model**: `model.json` (with a JSON Schema) and `architecture.md`, a ≈ 1–2k-token overview that agents load at the start of a session.
- **Answers from the model**: what depends on a service, the runtime path between two components, who calls an endpoint and what it triggers, which unit owns a file, and what a change affects. The map and the CLI compute these with the same code.
- **Risks, by severity**: `critical`, `high`, `medium` and `low`, each with the lines that prove it, why it matters and how to fix it. The scanner finds committed credentials, privileged or root containers, published database ports and unpinned images. The graph shows frontends that talk to databases, shared data stores, call cycles and long synchronous chains. The analyst adds what only the code shows, such as a route without authentication. It is not a full security scanner: it does not look for injection inside functions.
- **Team workflow**: `status` (is everything up to date with the code?), `check` (CI gate on drift, `forbid` rules and, with `--fail-on high`, open risks), and Mermaid or C4 (Structurizr) exports.

## When to use it

Use it when a question is about how the parts of a system fit together, and the answer has to rest on the code rather than on memory or an old diagram: onboarding onto an unfamiliar codebase, tracing how services communicate, reviewing what a change affects, listing the infrastructure, keeping architecture docs current in CI, or mapping a system split across repositories.

It is a poor fit for:
- **questions inside a function**: it stops at units and modules, so use code search or a language server;
- **what actually happens at runtime**: it is static analysis only. Reflection, service discovery, and URLs or topics computed at runtime show up as `unverified`, and a path is reachability, not an observed trace;
- **very small projects**, where reading the code costs less than building a model;
- **designing a future architecture**: it draws only what the code proves. A real system that is not in the code, such as a SaaS, can be added under `declare` in `.archimaps/config.json`.

## Installation

**Requirements:** an agent with terminal access and Node.js ≥ 18. There is no `npm install`: the dependencies are bundled.

**Any agent** (pick agents with `-a claude-code`, `-a cursor`, `-a codex`…):

```bash
npx skills@latest add mizabelgd/skills --skill=archimaps
```

**Claude Code plugin**, which also installs the `archimaps-analyst` subagent so the semantic pass runs in its own context:

```
/plugin marketplace add mizabelgd/skills
/plugin install mizabelgd-skills@mizabelgd
```

In Claude Code, use **one** of the two, or the skill shows up twice.

## Usage

Ask in natural language. In Claude Code you can also call `/mizabelgd-skills:archimaps` (plugin) or `/archimaps` (`npx skills`).

| Request | What happens |
|---|---|
| "Generate the Archimaps for this project." | Scan → semantic analysis → validation → opens the map |
| "Show the infrastructure map." / "Show the data flow." | Opens that perspective |
| "How do the services communicate?" | `query communication`, with confidence and evidence |
| "What depends on the orders service?" | `query dependents orders` |
| "Who calls `POST /api/orders`, and what does it trigger?" | `query endpoint orders "POST /api/orders"` |
| "Walk me through the checkout flow." | Opens Data Flow on that flow, step by step |
| "What does my change affect?" | `query impact` (uncommitted changes) or `--diff main...HEAD` |
| "Which component owns this file?" | `query where <file>` |
| "Is there anything insecure or bad practice here?" | `query risks`, worst first, with file:line and the fix |
| "Is the map up to date?" | `status` |
| "Fail CI if the architecture changes without review." | `check` (add `--fail-on high` to also fail on open high and critical risks) |
| "Give me a Mermaid diagram of the infrastructure." | `export --format mermaid --view infra` |
| "Update the map after my changes." | Rescan, reanalysis of only what went stale, and a changelog |

The CLI works by hand too: `node <skill-folder>/scripts/archimaps.mjs --help`. For several repositories, run `run . ../billing ../infra`. Repositories are linked only by explicit evidence, such as a host in configuration, a topic name or an image.

### What it writes

```
.archimaps/
├── model.json      # validated model (deterministic, diff-friendly): commit it
├── architecture.md # short overview for agents and newcomers: commit it
├── index.html      # the interactive map, offline, ≈ 2.5 MB, with redacted code around evidence (usually not committed)
├── analysis.json   # the analyst's overlay: responsibilities, flows, risks, suppressions
├── config.json     # optional, yours: name, roots, exclusions, declarations, forbid rules, accepted risks
└── cache/          # raw inventory (ignored by git)
```

**Is it up to date?** The map's **Model** panel and the top of `architecture.md` show the commit the model was built from. `status` rescans in memory, compares with `model.json`, checks that the map and overview were rendered from it, and exits 1 if not. Run it in CI to enforce it: [`references/model.md`](../../skills/engineering/archimaps/references/model.md#ci-archimaps-check) has a GitHub Actions example.

### Using the map

![A flow, step by step: the current step is highlighted on the map, and the panel shows its evidence](img/walkthrough.png)

- **Select a component** for its responsibilities, endpoints, relations and evidence. From there:
  - **Find path**: click a destination (or search for it) to get the runtime path between the two, with alternatives and a caveat when a gateway route could not be checked;
  - **Impact**: what calls it, or consumes what it publishes, two hops out, and the flows it takes part in;
  - **Isolate**: draws only the component and what it is directly related to, laid out again;
  - **Service Map**: its modules and the imports between them (double-click does the same).
- **Select an endpoint** to see who calls it (matched on the request path recorded in the code, through gateways), where it is handled, and what it triggers. What it triggers is *inferred*: the calls whose code sits in the handler's file, its module or a module it imports. **Show this request on the map** turns that into a walkthrough.
- **Pick a flow** in Data Flow to walk through it. `←` `→` move between steps, `S` switches between the map and a **sequence diagram**, `Esc` closes it.
- **Code**: every evidence location shows a few lines around the cited one (redacted like the snippets; `codeContext` in `config.json` changes or disables it). Under **Open code in**, choose VS Code, Cursor, Windsurf, Zed or a JetBrains IDE, and paths open the file at that line. This works when the map is opened from disk; otherwise paths are copied.
- The **legend** under the map describes only what is drawn in the current view: colour and arrowhead give the relation kind, solid, dashed and dotted lines give the confidence (in Data Flow, where dashes move with the data, fainter lines are less certain). Relation labels show on hover; the tag button shows them all.
![Risks: open risks by severity, and one of them with its evidence](img/risks.png)

- **Risks** (shield icon, or `R`): every open risk, filterable by severity. Each shows why it matters, how to fix it and the code that proves it, and cycles and chains can be walked through on the map. Cards on the map carry a disc with the worst open severity and the number of risks; a component's panel lists its risks. A risk accepted in `config.json` → `accept` (with a reason) stays listed, marked accepted.
- The **Ledger** (notebook icon) lists validation results, unknowns, limitations and changes.

Keys: `/` search, `1`–`4` perspective, `R` risks, `F` fit, `I` isolate, `S` sequence, `←` `→` steps, `T` theme, `M` animation, `L` re-layout. Views can be shared as deep links, such as `index.html#view=dataflow&flow=flow:checkout&seq=1&theme=dark` or `index.html#risks=1`; `archimaps open --flow <id> --editor cursor` opens one.

Every perspective reads in one direction: clients → gateways → services → brokers → stores in the System Map and Data Flow, with calls between services read left to right along the call chain, and top to bottom by layer in the Service and Infrastructure Maps. Lines are routed around the cards, never through them. The same model always produces the same picture.

## How it works

```
 repository ──► Discovery Engine ──► inventory.json (facts + file:line; comments ignored, secrets masked)
                       │
                       ▼
                Architecture Analyzer ──► model.base.json   (deterministic, explained rules)
                       │
                       ├──► analyst (subagent) ──► analysis.json   (responsibilities, flows, missed items, risks)
                       ▼
                Merge (+ config.json) ──► Validation Engine ──► graph risks ──► model.json, architecture.md
                       │
                       ▼
                index.html (Cytoscape.js + ELK, offline)
```

Scripts alone cannot understand a project's responsibilities or conventions, and an LLM alone cannot guarantee that nothing was made up. So the scripts produce verifiable facts, the analyst adds understanding, and the validator keeps **everything** traceable.

Details for contributors:
- [`references/model.md`](../../skills/engineering/archimaps/references/model.md): the model, confidence, validation rules, `status` and CI;
- [`references/detectors.md`](../../skills/engineering/archimaps/references/detectors.md): ecosystem coverage and how to extend it;
- [`references/analyst-guide.md`](../../skills/engineering/archimaps/references/analyst-guide.md): the semantic pass;
- [`SKILL.md`](../../skills/engineering/archimaps/SKILL.md): agent instructions and the file layout.

## Example and tests

[`examples/archimaps/shopfront/`](../../examples/archimaps/shopfront/) is the full output for the microservices fixture: a React storefront, an NGINX gateway, orders, payments, notifications and Kafka, with three named flows and the risks the scanner and the analyst found (a password in `docker-compose.yml`, images that run as root, a total taken from the client, a charge repeated on redelivery). Open `.archimaps/index.html` in a browser, and press `R`.

`npm test` from the collection root runs the tests in [`tests/archimaps/`](../../tests/archimaps/). They include negative assertions: no links from folder proximity, no import mistaken for a call, comments and docs ignored, placeholders and environment reads never reported as secrets.

## Known limitations (v0.1)

- **Bazel**: only packages with a deployable target become units.
- **Ruby, PHP, Rust and Elixir**: manifests and routes are detected, but fewer clients; the model flags this.
- **Very large perspectives (> 700 nodes)** use a force-directed layout instead of the hierarchical one, without routed lines.
- **Risks** come from configuration, the shape of the graph and the analyst. Archimaps does not look for vulnerabilities inside functions, such as injection: pair it with a code scanner. Development defaults, such as a password in a local `docker-compose.yml`, are reported like any other literal. Accept them with a reason.
- **What an endpoint triggers** comes from file locations and imports, not from a call graph: a call listed for one endpoint may belong to another endpoint of the same module.

## Licenses

Code: MIT. Cytoscape.js, cytoscape-elk and js-yaml: MIT. elkjs: EPL-2.0. Lucide icons: ISC. Geist and Geist Mono fonts: SIL OFL 1.1. The license files are in `skills/engineering/archimaps/assets/vendor/`, `assets/fonts/` and `scripts/vendor/`.
