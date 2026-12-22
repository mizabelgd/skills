# Archimaps

Explains how a repository is built, from its architecture down to the implementation, as an interactive map where every claim points to the file and line that prove it. It covers the system's components, use cases and requests step by step, business rules, the data model, infrastructure and engineering risks. It also answers questions such as "what depends on this service?" from the same model.

**When to use it:** to learn an unfamiliar codebase, trace how services communicate, see what a change affects, find what to fix first, or keep architecture docs current in CI.

**When not to:** for a full call graph, runtime traces (it is static analysis only) or designing a future architecture (it draws only what the code proves).

- Installation, screenshots and full documentation: [`docs/archimaps/`](https://github.com/mizabelgd/skills/blob/main/docs/archimaps/README.md) in the collection repository
- Agent instructions: [`SKILL.md`](SKILL.md)
- CLI help: `node scripts/archimaps.mjs --help` (Node ≥ 18, no install step)

Licenses: code MIT; bundled libraries and fonts keep their own licenses, in `assets/vendor/`, `assets/fonts/` and `scripts/vendor/`.
