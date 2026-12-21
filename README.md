# Skills

A collection of skills for coding agents (Claude Code, Codex, Cursor, Gemini CLI, Copilot, OpenCode and others), in the open [Agent Skills](https://agentskills.io) format: each skill is a folder with a `SKILL.md`.

## Installation

<details open>
<summary><b>Any agent</b>: <code>npx skills</code></summary>

```bash
npx skills@latest add mizabelgd/skills                     # pick skills and agents interactively
npx skills@latest add mizabelgd/skills --skill=archimaps   # a single skill
npx skills@latest add mizabelgd/skills -a cursor           # straight to one agent
```

To update, run `npx skills@latest update`.

The `skills` installer needs Node ≥ 22.20 (an older Node fails with `Map.groupBy is not a function`). The skills themselves need only Node ≥ 18 once installed. On an older Node, use the Claude Code plugin or `gemini skills install` below.

</details>

<details>
<summary><b>Claude Code</b>: plugin (includes the subagents)</summary>

```
/plugin marketplace add mizabelgd/skills
/plugin install mizabelgd-skills@mizabelgd
```

The plugin installs the promoted skills and the subagents in `agents/`, such as `archimaps-analyst`. In Claude Code, install **either** the plugin **or** through `npx skills`. With both, every skill shows up twice.

</details>

<details>
<summary><b>Gemini CLI</b></summary>

```bash
gemini skills install https://github.com/mizabelgd/skills.git --path skills/engineering
```

</details>

## Catalog

### Engineering

Skills for understanding, designing and maintaining software.

- <img src="docs/archimaps/img/icon-small.svg" alt="" width="18" align="top"> **[archimaps](./skills/engineering/archimaps/)**: discovers the real architecture of a repository and presents it as interactive maps with traceable evidence. It offers four perspectives: System Map, Service Map, Data Flow and Infrastructure Map, plus engineering risks by severity, change-impact queries, a CI drift check and Mermaid/C4 export. Requires Node ≥ 18. [Documentation](docs/archimaps/README.md).
  *"Generate the Archimaps for this project"*, *"How do the services communicate?"*, *"What depends on the orders service?"*

<p align="center"><img src="docs/archimaps/img/system-map.png" alt="Archimaps: System Map" width="720"></p>

## Repository layout

```
skills/
├── .claude-plugin/
│   ├── marketplace.json      # catalog for /plugin marketplace add
│   └── plugin.json           # the plugin: list of promoted skills
├── agents/                   # plugin subagents (Claude Code)
├── skills/
│   ├── engineering/          # category → one folder per skill
│   │   └── archimaps/        # SKILL.md + scripts/ + references/ + assets/: only what gets installed
│   ├── in-progress/          # beta: kept out of the plugin and the catalog
│   └── deprecated/           # no longer maintained
├── tests/<skill>/            # tests and fixtures (never installed)
├── examples/<skill>/         # sample outputs
├── docs/<skill>/             # images and long-form documentation
├── scripts/check-skills.mjs  # validates layout, frontmatter, plugin, catalog and versions
├── CHANGELOG.md              # release notes, one section per version
├── SCOPE.md                  # what is in and out of scope
├── GLOSSARY.md               # the terms used across skills, docs and issues
└── CONTRIBUTING.md           # how to report issues and send changes
```

Each skill folder contains **only** what the agent needs at run time, because that folder is what `npx skills` copies. Tests, fixtures, examples and images live outside it.

## Development

```bash
npm test         # validates the layout and runs every skill's tests
npm run check    # layout validation only
```

To create a new skill, follow the conventions in [AGENTS.md](AGENTS.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SCOPE.md](SCOPE.md). Terms are defined in [GLOSSARY.md](GLOSSARY.md); release notes are in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE). Third-party components bundled in each skill keep their own licenses, which ship alongside the files.
