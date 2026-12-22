# Skills

Skills for coding agents (Claude Code, Codex, Cursor, Gemini CLI, Copilot, OpenCode and others), in the open [Agent Skills](https://agentskills.io) format.

## Catalog

### Engineering

- <img src="docs/archimaps/img/icon-small.svg" alt="" width="18" align="top"> **[archimaps](./skills/engineering/archimaps/)**: explains how a repository is built, from architecture to implementation, as interactive maps where every claim points to the code that proves it. [Documentation](docs/archimaps/README.md).

  Ask your agent: *"Generate the Archimaps for this project"* or *"What depends on the orders service?"*

<p align="center"><img src="docs/archimaps/img/system-map.png" alt="Archimaps: System Map" width="720"></p>

## Installation

```bash
npx skills@latest add mizabelgd/skills
```

It asks which skills and agents to install for. The installer needs Node ≥ 22.20; on an older version, use one of the options below. The skills themselves run on Node ≥ 18.

<details>
<summary><b>Claude Code plugin</b> (includes the subagents)</summary>

```
/plugin marketplace add mizabelgd/skills
/plugin install mizabelgd-skills@mizabelgd
```

Use **either** the plugin **or** `npx skills` in Claude Code. With both, every skill shows up twice.

</details>

<details>
<summary><b>Gemini CLI</b></summary>

```bash
gemini skills install https://github.com/mizabelgd/skills.git --path skills/engineering
```

</details>

To update an `npx skills` installation, run `npx skills@latest update`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) to report an issue, send a change or find your way around the repository. Release notes are in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE). Third-party components bundled in each skill keep their own licenses, which ship alongside the files.
