# Archimaps

Discovers a repository's real architecture and renders it as an interactive, evidence-backed map (System Map, Service Map, Data Flow, Infrastructure Map). It also writes a short `architecture.md` overview and answers dependency, path, endpoint, file-ownership and change-impact questions from the model. It also points out engineering risks, each with a severity and the lines that prove it: committed credentials, privileged containers, frontends talking to databases, call cycles, and what the analyst finds in the code. In the map, a flow, a path between two components or a request to an endpoint can be walked through step by step, on the map or as a sequence diagram, with the code behind each step.

**When to use it:** to learn an unfamiliar codebase, trace how services communicate, see what a change affects, find what to fix first, or keep architecture docs current in CI. It is not for questions inside a function (it stops at modules), runtime traces (it is static analysis only) or designing a future architecture (it draws only what the code proves).

- Agent instructions: [`SKILL.md`](SKILL.md)
- Full documentation, screenshots and installation: [`docs/archimaps/README.md`](https://github.com/mizabelgd/skills/blob/main/docs/archimaps/README.md) in the collection repository
- CLI help: `node scripts/archimaps.mjs --help` (Node ≥ 18, no install step)

Licenses: code MIT; bundled libraries and fonts keep their own licenses, in `assets/vendor/`, `assets/fonts/` and `scripts/vendor/`.
