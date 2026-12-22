<p align="center"><img src="img/icon.svg" alt="Archimaps icon" width="128"></p>

# Archimaps

> *"Give me a place to stand, and I shall move the world."* — Archimedes of Syracuse

**Archimaps** is a skill for coding agents (Claude Code, Codex, Cursor, Gemini CLI and others). It **explains how a repository is built**, from its architecture down to the implementation, as an **interactive map**. Every component and relation points to the file and line that prove it; anything inferred is marked as such, and anything that could not be determined is listed as unknown.

![Perspectives: System Map, Service Map, Data Flow, Infrastructure](img/system-map.png)

## Why Archimaps

You can already ask your agent how a project works, or draw a diagram by hand. Archimaps is for when that answer has to be checked, shared and still be right next month:

| Instead of… | The problem | With Archimaps |
|---|---|---|
| **Asking the agent each time** | It reads the code again in every session, and you cannot easily tell what it verified from what it guessed | The answers come from a saved model, each with its file and line, and guesses are marked `inferred` |
| **Drawing a diagram by hand** | It goes out of date without anyone noticing | One command tells you whether the map still matches the code, and CI can enforce it |
| **Generating a dependency graph** | It shows which file imports which, not what the system does | It also explains use cases, business rules, data, infrastructure and risks, and never presents an import as a runtime call |

It suits you best if you are joining an unfamiliar codebase, reviewing what a change affects, or keeping a team's architecture docs current. It is not for everything: see [when not to use it](#when-not-to-use-it).

## Installation

You need an agent with terminal access and Node.js ≥ 18. There is no `npm install`: the dependencies are bundled.

### Any agent

```bash
npx skills@latest add mizabelgd/skills --skill=archimaps
```

It detects the agents you have and asks where to install. To go straight to one, add its `-a` value:

| Agent | Add to the command | Agent | Add to the command |
|---|---|---|---|
| Claude Code | `-a claude-code` | Kiro CLI | `-a kiro-cli` |
| Codex | `-a codex` | Junie (JetBrains) | `-a junie` |
| Cursor | `-a cursor` | Zed | `-a zed` |
| GitHub Copilot | `-a github-copilot` | Amp | `-a amp` |
| Gemini CLI | `-a gemini-cli` | Droid (Factory) | `-a droid` |
| Antigravity | `-a antigravity` | Devin for Terminal | `-a devin` |
| Windsurf | `-a windsurf` | Augment | `-a augment` |
| OpenCode | `-a opencode` | Continue | `-a continue` |
| Cline | `-a cline` | Goose | `-a goose` |
| Roo Code | `-a roo` | Warp | `-a warp` |
| Kilo Code | `-a kilo` | OpenHands | `-a openhands` |
| Trae | `-a trae` | Qwen Code | `-a qwen-code` |

For any other agent, see the installer's [full list](https://github.com/vercel-labs/skills/blob/main/docs/agents.md).

- **Several agents at once:** `-a codex cursor github-copilot`.
- **For all your projects**, not only the current one: add `-g`.
- **To update the skill:** `npx skills@latest update`.

The installer needs Node ≥ 22.20. On an older version, use one of the options below.

### Claude Code plugin

It also installs the `archimaps-analyst` subagent, so the semantic pass runs in its own context:

```
/plugin marketplace add mizabelgd/skills
/plugin install mizabelgd-skills@mizabelgd
```

In Claude Code, use **either** the plugin **or** `npx skills`, or the skill shows up twice.

### Gemini CLI, without `npx skills`

```bash
gemini skills install https://github.com/mizabelgd/skills.git --path skills/engineering
```

## Usage

Ask in natural language:

- "Generate the Archimaps for this project." (start here: it builds the map and opens it)
- "Explain this project."
- "What happens in the code when a member borrows a tool?"
- "What depends on the orders service?"
- "What does my change affect?"
- "Is there anything insecure or bad practice here?"

In Claude Code you can also call `/mizabelgd-skills:archimaps` (plugin) or `/archimaps` (`npx skills`).

**[Using the map](using-the-map.md)** has more requests, the commands behind them, and a tour of the map with its shortcuts.

## What you get

- **Four perspectives** in one offline HTML file: System Map, Service Map, Data Flow and Infrastructure Map.
- **A guide to the code**: what the system does, its concepts and decisions, where to change what, and what to read first.
- **Use cases and requests, step by step**: sequence diagrams with the code behind each step.
- **Business rules and the data model**: the limits the code enforces, the tables and their keys, and the states an entity goes through.
- **Risks by severity**: each with the lines that prove it, why it matters and how to fix it.
- **A model you can query and check in CI**: dependencies, change impact, drift, and Mermaid or C4 export.

It writes everything to `.archimaps/`:

| File | What it is | Commit it? |
|---|---|---|
| `model.json` | The validated model: deterministic and diff-friendly | Yes |
| `architecture.md` | A short overview for agents and newcomers | Yes |
| `index.html` | The interactive map, ≈ 2.5 MB, with redacted code around the evidence | Usually not |
| `analysis.json` | What the analyst wrote: guide, areas, rules, use cases, flows, risks | Yes: `check` uses it |
| `config.json` | Optional, yours: name, roots, exclusions, declarations, forbid rules, accepted risks | Yes: `check` uses it |
| `cache/` | The raw inventory | No: ignored by git |

## Is the map up to date?

The map does not update itself when the code changes. To find out whether it still matches, ask your agent **"Is the map up to date?"**. It runs `archimaps status`, which rescans the code without writing anything and compares it with the map:

| Answer | What it means | What to do |
|---|---|---|
| `✔ Up to date` | The components and relations match the code, and the map and overview were built from the current model | Nothing |
| `✔ Up to date`, with warnings | The architecture is the same, but something may be off. Usually, cited files changed, so line references or the analyst's explanations may be stale | Read the lines marked `⚠`, and [update it](#update-it) when convenient |
| `✖ Out of date` | The architecture changed, or the map was not rebuilt from the current model. It lists what differs | [Update it](#update-it) |

With only the map open, its **Model** panel shows the commit it was built from, and so does the top of `architecture.md`. That tells you how old it is, not whether it still matches: only `status` compares it with the code.

### Update it

Ask your agent **"Update the map after my changes."** It rescans the code, revises only the explanations that may have gone stale, rebuilds the map and reports what changed. Then commit `.archimaps/`.

You can also run part of the update yourself, without an agent:

```bash
node <skill-folder>/scripts/archimaps.mjs run
```

`<skill-folder>` is where the skill was installed: usually `.agents/skills/archimaps` in the project, or `.claude/skills/archimaps` for Claude Code (under your home folder if you used `-g`).

| Part of the map | `run` alone | Asking the agent |
|---|---|---|
| **Structure**: components, relations, endpoints, infrastructure, and the risks found by the scanner and the graph | Updated | Updated |
| **Explanations**: guide, use cases, business rules, and the risks found by the analyst | Kept as they were | Revised where stale |

After `run` alone, `status` can say `✔ Up to date` and still show a `⚠` that the explanations may be out of date. Ask the agent for the update to clear it.

### Enforce it in CI

Run `status` in CI: it exits 1 when the map is out of date. There is a [GitHub Actions example](../../skills/engineering/archimaps/references/model.md#ci-archimaps-check).

## Examples

GitHub shows the maps only as source code, so clone or download this repository and open `.archimaps/index.html` of either one in a browser:

- [`toolshed`](../../examples/archimaps/toolshed/): a single full-stack application, with its guide, business areas, use cases, a lifecycle and rules. Start here to see the implementation level.
- [`shopfront`](../../examples/archimaps/shopfront/): microservices with a React storefront, an NGINX gateway and Kafka, with three named flows. Press `R` to see its risks.

## When not to use it

- **For a full call graph.** Use cases show the steps worth reading, not every call: use code search or a language server for the rest.
- **To see what happens at runtime.** It is static analysis only, so a path is reachability, not an observed trace.
- **On very small projects**, where reading the code costs less than building a model.
- **To design a future architecture.** It draws only what the code proves. A real system that is not in the code, such as a SaaS, can be added under `declare` in `.archimaps/config.json`.

## Before you rely on it

- **It is not a full security scanner.** It does not look for vulnerabilities inside functions, such as injection: pair it with a code scanner.
- **Inferred steps are not in execution order.** In a request, they come from the imports its handler uses. Use cases, written by the analyst, are in execution order.
- **The analyst's sentences need a reader.** The validator checks that the cited lines exist, not that the sentence about them is right.

[How it works](how-it-works.md) covers the pipeline, language coverage and all [known limitations](how-it-works.md#known-limitations).

## Licenses

Code: MIT. Cytoscape.js, cytoscape-elk and js-yaml: MIT. elkjs: EPL-2.0. Lucide icons: ISC. Geist and Geist Mono fonts: SIL OFL 1.1. The license files are in `skills/engineering/archimaps/assets/vendor/`, `assets/fonts/` and `scripts/vendor/`.
