---
name: archimaps
description: Explain how a repository is built, from architecture to implementation, as interactive, evidence-backed maps (System Map, Service Map, Data Flow, Infrastructure Map) and a guide. Use when the user asks to map, diagram, understand or onboard onto a codebase; what the code does step by step in a use case; where a business rule lives or where to change something; how services communicate; the data flow or data model; the infrastructure; which components depend on a service; who calls an endpoint and what it triggers; what a change or pull request affects; which component owns a file; what is risky or bad practice, by severity; to export architecture diagrams (Mermaid, C4/Structurizr); to check architecture drift or rules in CI; or to update the architecture map after changes. Works in any language and also answers in Portuguese ("gere o Archimaps", "me explica esse projeto", "onde fica essa regra?", "quem depende deste serviço", "o que esta mudança afeta").
argument-hint: "[generate | update | system | service <name> | dataflow | infra | impact | ask <question>] [paths...]"
allowed-tools: Bash(node "${CLAUDE_SKILL_DIR}/scripts/archimaps.mjs" *), Read, Grep, Glob, Write, Edit, Agent
---

# Archimaps

Archimaps turns a repository into an **evidence-backed architecture model** (`.archimaps/model.json`), an **overview** (`.archimaps/architecture.md`) and an **interactive offline map** (`.archimaps/index.html`) with four perspectives: System Map, Service Map, Data Flow and Infrastructure Map.

The result should read as if the tech lead of this repository, who is also its architect, had drawn it for the team. A developer who has never seen the code should learn what it does, how it is organised and why, which rules it holds, what runs when a user does something, and where to change what. The scope is **this repository**: outside systems appear only at its border, at the line of code that reaches them.

The scanner finds the structure. The meaning comes from the **semantic pass**, so a map without it is only half the result.

It is a discovery tool, not a diagram generator. **Never invent** components, dependencies or relations. Everything on the map must cite a file and line, or be explicitly marked `inferred` (with a written rationale) or `unverified`.

## Locating the CLI

The CLI is `scripts/archimaps.mjs`, inside this skill's directory (the folder that contains this `SKILL.md`). It is zero-install and needs only Node ≥ 18.

- In Claude Code, the skill directory is `${CLAUDE_SKILL_DIR}`.
- In any other agent, or if the text above still shows a literal `${...}` variable, use the absolute path of the folder that contains this file.

Run every command from the **project root** (the directory that will hold `.archimaps/`). Always spell out the full absolute path to the script, because shell variables do not persist between commands:

```bash
node "<skill-dir>/scripts/archimaps.mjs" --help
```

Below, `archimaps` is short for `node "<skill-dir>/scripts/archimaps.mjs"`.

## Token budget (read this first)

The point of the model is that you answer from it instead of re-reading the code.

- **Never `Read` `.archimaps/model.json`, `.archimaps/index.html` or `.archimaps/cache/*`.** The model grows to megabytes on real systems and the map is ~2.5 MB. Use `query`.
- **Prefer text output.** `query … --json` is several times larger. If you need JSON, add `--fields id,name,kind,confidence`.
- **Start from `.archimaps/architecture.md`** when it exists (≈ 5–10k tokens): what the system is, concepts, modules, business rules, use cases, where to change what, how to run and test, stores, communication and open questions. Use `query` for details.
- If a query prints `⚠ … changed since the model was built`, run `archimaps run` before trusting the answer.
- When an existing `.archimaps/` may be old (a new session, a fresh checkout), run `archimaps status` first. If it says `outdated`, follow **Update** before answering.

## Pipeline

| Stage | Who | Output |
|---|---|---|
| Discovery Engine | `run` (scanner + detectors) | `.archimaps/cache/inventory.json`: raw facts with file:line |
| Architecture Analyzer, deterministic | `run` | `.archimaps/cache/model.base.json` |
| Architecture Analyzer, semantic | **analyst subagent** | `.archimaps/analysis.json` (overlay: guide, business areas, rules, use cases, lifecycles, responsibilities, missed items, flows, risks, suppressions) |
| Validation Engine | `build` | checks every evidence, downgrades or rejects what it cannot prove; derives the graph risks |
| Outputs | `build` | `model.json`, `architecture.md`, `index.html` (single file, offline) |

`model.json` and `architecture.md` are **generated files**. Never edit them by hand. Change `analysis.json` (analyst findings) or `config.json` (human declarations and rules), then run `build`.

Test, fixture and example folders (`tests/`, `__tests__/`, `fixtures/`, `examples/`, …) are skipped by default and reported in the limitations. Set `"scanTestDirs": true` in `config.json` to scan them.

## Route the request

| The user asks… | Do |
|---|---|
| "Generate the Archimaps", "map this project", "gere o Archimaps" | **Generate** (below) |
| "Show the infrastructure map", "mostre o fluxo de dados" | If `.archimaps/model.json` exists: `archimaps open --view infra` (or `system`, `service`, `dataflow`). Otherwise Generate first. |
| "How do the services communicate?" | `archimaps query communication`, then explain it, citing confidence and evidence |
| "What depends on X?", "quem depende de X?" | `archimaps query dependents "X" [--depth 2]` |
| "Who uses this file?", "quem usa este arquivo?" | `archimaps query dependents <file>` (the files that import it) or `archimaps query impact <file>` (everything it reaches, and the tests that cover it). For a `.proto`, `impact` lists who serves and calls each service |
| "What does X depend on?" | `archimaps query dependencies "X"` |
| "How does data get from A to B?" | `archimaps query path "A" "B"` and `archimaps query flows` |
| "Who calls this endpoint?", "what does `POST /orders` trigger?" | `archimaps query endpoint "<unit>" "POST /orders"` (without the endpoint, it lists them). Callers are matched on recorded request paths; what it goes through and triggers is **inferred** from the files the handler's imports reach, not from a call graph: say so. To show it, `archimaps open --request "POST /orders"` opens its sequence diagram. |
| "Explain this project", "how is the code organised?", "me explica esse projeto" | `archimaps query guide`, or read `architecture.md`; then `archimaps open` (the Guide opens beside the map) |
| "What happens in the code when a user does X?" | `archimaps query usecases "X"` (each step has its file:line), then `archimaps open --usecase <id>` |
| "Where is the rule for X?", "where do I change X?" | `archimaps query guide` (Where to change what) and `archimaps query find "X"`; `query show <module or area>` lists its rules, cautions and key files |
| "Which environment variables does it need?" | `archimaps query env [unit]`: what each is for, where it is read and set, what happens without it |
| "Which endpoints does this screen call?", "who calls `/queues` in the front end?" | `archimaps query calls "<file, path or unit>"` |
| "How do I run, test or deploy this?", "como rodo o projeto?" | The section "Run, test, ship" at the top of `architecture.md`; `archimaps query workflow` has every command, alternative, test and pipeline. The commands are quoted from the repository and were not executed: say so. Give one alternative ("Option 2: local cluster"), not all of them in a row. |
| "Walk me through the checkout flow", "show me how a request goes through" | `archimaps open --view dataflow --flow <flow-id>` (ids from `query flows`): the map opens its sequence diagram, with a switch to the map. For a use case, `open --usecase <id>`. In the map, **Find path** on a component does the same for any two components. |
| "Tell me about X" | `archimaps query show "X"`, then `archimaps open --focus <id>` if useful |
| "What owns this file?", "where does this code live?" | `archimaps query where <file>` |
| "What does my change / this PR affect?", "o que esta mudança afeta?" | `archimaps query impact` (uncommitted changes), `--diff main...HEAD` (a branch), or `query impact <files…>`. For one function, `query impact "<file>#<name>"`; a diff is narrowed to the functions it touches |
| "Is anything insecure or bad practice here?", "tem algum risco de segurança?", "what should we fix first?" | `archimaps query risks` (worst first; `--min high` to narrow, `query risks "X"` for one component). Each risk has a severity (`critical`, `high`, `medium`, `low`), the lines that prove it, why it matters and how to fix it. Report the critical and high ones by name, with file:line, and the counts of the rest. In the map: the shield button, or `archimaps open` then **R**. Archimaps checks configuration and the shape of the architecture, plus what the analyst proved in the code: it is not a full security scanner, so say so if asked for an audit. |
| "Why was something dropped?", "what's uncertain?" | `archimaps query validation`, `archimaps query unknowns` |
| "Give me a diagram for the docs / the PR" | `archimaps export --format mermaid [--view system\|service\|dataflow\|infra]` or `--format structurizr` (C4). Add `--file <path>` to write it. |
| "Is the map up to date?", "o mapa está atualizado?" | `archimaps status`. Report the verdict, the commit it was built from, and any warnings. If `outdated`, offer **Update**. |
| "Fail CI when the architecture drifts or breaks a rule" | `archimaps check` (exit 1 on drift or a `forbid` violation). Rules go in `config.json` → `forbid`. Add `--fail-on high` (or `critical`, `medium`, `low`) to also fail on open risks at that severity or above; a risk accepted on purpose goes in `config.json` → `accept`, with a reason. To also catch an `architecture.md` that was not re-rendered, gate on `archimaps status` plus `check --rules-only`. `references/model.md` has a GitHub Actions example. |
| "Update the map after my changes" | **Update** (below) |
| Something exists but is not in the code (external SaaS, manual infra) | Add it to `.archimaps/config.json` under `declare` (see `references/model.md`). It shows as `declared`, never as discovered. |

If the user asks a question and `model.json` is missing, run Generate first. A deterministic-only run (`run` without the analyst) is fine for quick answers, but say that the semantic pass was skipped.

Always answer from `query` output, never from memory of the code. Quote the confidence level. For `inferred` or `unverified` items, give the rationale.

### Reading query answers correctly

- `dependents` / `dependencies` default to **runtime** relations (`runtime-call`, `async-message`). Add `--kind all` to include `config` and `deployment`, or `--kind code-dependency` for imports. Async messages follow the data: the dependents of a publisher are its topic and the topic's consumers. Entries at depth 2 or more say `via <hop>`.
- `path` returns runtime paths, shortest first, plus up to two alternatives. Through a gateway, the request path must match the route the gateway forwards. If it could not be checked, the answer says `route through <gateway> not verified`; repeat that caveat. A path is reachability built from evidenced hops, not observed traffic: say so when it matters.
- `impact` lists the changed units, what depends on them at runtime (depth 2), the named flows they take part in, and what reaches the changed files through imports: files, tests, use cases, areas, screens and requests. Inside a single unit, that second part is the answer. In JavaScript, TypeScript, Go and Python it follows the names each file takes from the changed one, statement by statement, so `file#name` gives the narrowest answer; other languages count the whole file. A data file (JSON, YAML, a template) lists who writes its name or its ids. An import shows what *can* be affected: start with the direct ones, and say so. Files outside any unit are mapped through the components that cite them (e.g. `docker-compose.yml`).

## Generate

1. **Discover and analyze, deterministic pass:**
   `archimaps run`
   Read the JSON summary: counts, confidence, unknowns, limitations.

   For a system split across repositories, **save the roots** in `.archimaps/config.json` before running, with paths relative to the project root: `"roots": [".", "../billing", "../infra"]`. Then plain `run`, `status` and `check` cover all of them. Roots passed only on the command line are not remembered: the next plain `run` would drop the other repositories from the map.

2. **Semantic pass.** Pick the first option your agent supports:
   - **The dedicated subagent** (Claude Code plugin install): delegate to the `archimaps-analyst` agent (listed as `<plugin>:archimaps-analyst`).
   - **Any subagent or task tool**: delegate to a general-purpose subagent. Tell it to read and follow `<skill-dir>/references/analyst-guide.md`.
   - **No subagents**, or a small repository (≲ 30 source files): do the pass yourself, following `references/analyst-guide.md`. On a repository this small, reading the code directly costs about as much as the brief, so keep the pass short.

   Whoever does the pass needs the project root, the CLI path (`<skill-dir>/scripts/archimaps.mjs`), the guide path, and any focus the user asked for. The pass writes `.archimaps/analysis.json`, then runs `seal` and `build`.

   The pass is done when the JSON summary of `build` shows `explained.missing` empty, or when each remaining entry is something this repository really does not have. If much is missing, send the analyst back once with that list.

   If you skip this pass entirely, say so plainly: the user gets the structure of the code, not an explanation of it.

3. **Validate:**
   `archimaps build`, then `archimaps query validation`.
   If the analyst's items were rejected or downgraded, fix `analysis.json` only when you have real evidence. Otherwise leave them downgraded.

4. **Open:**
   `archimaps open` (add `--view <system|service|dataflow|infra>` to match what the user asked, and `--editor vscode|cursor|windsurf|zed|jetbrains` if the user names an editor: file paths in the map then open there).
   In a headless or remote environment it does not launch a browser, but prints the map's path. Give that path to the user.

5. **Report**, in the user's language, briefly:
   - what the system is and how the code is organised (from the guide), with its stores and integrations;
   - the use cases and business areas the map explains, and which one to open first;
   - the main communication paths and flows, when there is more than one unit;
   - anything surprising the pass found (a caution, a doc that contradicts the code);
   - the confidence split (confirmed / inferred / unverified);
   - the open risks: counts by severity, and each critical or high one in one line with its file:line;
   - the unknowns and limitations that matter;
   - the paths to `.archimaps/index.html` and `.archimaps/architecture.md`, and what to commit: everything in `.archimaps/` except, usually, `index.html` (≈ 2.5 MB, rewritten on every build; `cache/` is already ignored);
   - one line on how to explore it: read the **Guide** beside the map, pick a use case or a request in Data Flow to see its sequence diagram, select any module or area for its rules and key files.

   Do not dump the whole model.

6. **Offer, once**, to add a pointer to the overview in the project's agent instructions (`AGENTS.md`, `CLAUDE.md` or equivalent), so later sessions start oriented without re-exploring:
   `Architecture overview: .archimaps/architecture.md (generated by Archimaps; refresh with the archimaps skill).`
   Edit that file only if the user agrees.

## Update after changes

1. `archimaps run` rescans everything. It is fast, and the IDs are stable. **Keep its `changelog`** (added, removed and changed components and relations): this step already updates `model.json`, so a later `build` compares with the new model.
   If the map covers several repositories, check first that `config.json` lists them under `roots` (see **Generate**, step 1).
2. `archimaps stale` reports:
   - files changed since the analyst overlay was sealed, and the overlay items that cite them;
   - `reshapedUnits`: annotated units that gained or lost files;
   - orphan annotations, new components and unannotated units;
   - `unevidencedAnnotations`: responsibilities that cite nothing, so their staleness cannot be tracked.
3. If `needsAnalyst` is true, run the analyst again with the stale report. Tell it to revisit **only** those items and to keep everything else.
4. Report what changed: the `changelog` of step 1, plus that of the analyst's `build` if step 3 ran.
5. `archimaps status` should now say `Up to date`.
6. `archimaps open`.

For pull requests, `archimaps query impact --diff <base>...HEAD` gives reviewers the blast radius. `archimaps check` in CI flags unreviewed architecture changes.

## Precision rules (non-negotiable)

- **Evidence or nothing.** A `confirmed` item needs at least one `{file, line}` that the validator can find. If you cannot cite it, it is `inferred` (with a `rationale`) or `unverified`.
- **Code dependency ≠ runtime communication.**
  - An import gives a `code-dependency`.
  - A network call, a query or a message gives a `runtime-call` / `async-message`.
  - The validator downgrades runtime relations backed only by imports.
- **No proximity inference.** Two folders side by side (`services/a`, `services/b`) prove nothing. Only config, URLs, topics, image references or code do.
- **Configuration is evidence of intent, not of traffic.** An env var pointing at a host gives a `config` relation. A `runtime-call` also needs code that uses that config or client.
- **Unknown is a valid answer.** Record it in `unknowns` and keep going. Partial maps with honest gaps beat complete-looking guesses.
- **Never print secrets.** Snippets are redacted automatically; do not paste `.env` values into chat or overlays. When you report a leaked credential, give its file:line, never its value.
- **A risk is a claim too.** It cites the lines that prove it. Do not raise a severity the catalog fixed, and do not report a risk the model does not contain as if Archimaps found it.

## Files

- `scripts/archimaps.mjs`: CLI (run, build, status, check, open, export, brief, seal, stale, query)
- `scripts/lib/`:
  - `walk.mjs`, `scanner.mjs` + `detectors/*`: Discovery Engine
  - `analyzer.mjs`: Architecture Analyzer
  - `requests.mjs`: the files and modules each request goes through
  - `insights.mjs`: guide, business areas, rules, use cases and lifecycles (merge, validation, coverage)
  - `model-ops.mjs`: overlay merge, changelog, seal, staleness
  - `provenance.mjs`: git commit of a build, model fingerprint in the map (`status`)
  - `validate.mjs`: Validation Engine
  - `file-impact.mjs`, `symbols.mjs`: what reaches a file, or one name in it, through imports read from the working tree
  - `query.mjs`: queries (paths, impact, where, compact JSON)
  - `context.mjs`, `render.mjs`, `export.mjs`: architecture.md, the HTML map (with redacted code around each evidence line), Mermaid/Structurizr
  - `rules.mjs`: `forbid` rules for `check`
  - `risk-rules.mjs`, `risks.mjs`, `detectors/hygiene.mjs`: the risk catalog, risks derived from the graph, risks visible in one file; `accept` and `check --fail-on`
- `schema/archimaps.schema.json`: the technology-independent model (JSON Schema)
- `references/model.md`: read when you need confidence semantics, validation rules, what `status` checks, a CI setup, the risk catalog and severities, or to write `config.json` (`declare`, `forbid`, `accept`, `scanTestDirs`, `codeContext`)
- `references/analyst-guide.md`: read before doing the semantic pass yourself
- `references/detectors.md`: read when coverage looks wrong for an ecosystem, or to add a detector
- `assets/viewer/`: the map (Cytoscape.js + ELK, vendored, offline). `graph.js` holds the graph questions (paths, dependents, endpoints) that both the map and `query.mjs` run.
