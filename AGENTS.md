# Repository conventions

This repository is a collection of agent skills in the open Agent Skills format. It ships three ways:
- as a single Claude Code plugin (`.claude-plugin/`);
- through `npx skills add <owner>/skills`;
- through `gemini skills install`.

## Layout

- `skills/<category>/<skill-name>/SKILL.md`: one folder per skill. The folder name is the skill's `name`.
- Categories (lowercase-kebab-case):
  - `engineering`;
  - `in-progress` (beta, not promoted);
  - `deprecated`;
  - `misc` (kept, but not promoted).
- Add a category only when a skill needs it, and give it a section in `README.md`.
- `agents/<name>.md`: Claude Code subagents shipped with the plugin. The skill itself must work without them.
- `tests/<skill-name>/`, `examples/<skill-name>/`, `docs/<skill-name>/`: development files. They are never installed.

## Rules for a skill folder

1. **Only runtime files go inside it**: `SKILL.md`, `scripts/`, `references/`, `assets/`, `schema/`, and an optional `README.md` for humans. Tests, fixtures, example outputs and screenshots go in the top-level folders.
2. **Frontmatter**:
   - `name` must equal the folder name: lowercase-kebab-case, ≤ 64 chars.
   - `description` must say what the skill does **and when to use it**, in ≤ 1024 chars.
   - Claude-only fields (`allowed-tools`, `argument-hint`) are allowed; other agents ignore them.
3. **Agent-agnostic body**:
   - Refer to bundled files by their path relative to the skill folder.
   - If you use `${CLAUDE_SKILL_DIR}` or other Claude Code variables, also say what to use in other agents: "the folder that contains this SKILL.md".
4. **No install step**:
   - Scripts run with what an agent already has (Node ≥ 18, Python 3, or a POSIX shell).
   - Vendor dependencies into the skill, together with their licenses.
5. **Keep `SKILL.md` under ~500 lines.** Put detail in `references/` and say when to read each file.
6. **No secrets, no personal data**, including in fixtures and examples.

## Adding or promoting a skill

1. Create `skills/<category>/<name>/SKILL.md`. Start in `skills/in-progress/` if it is not ready.
2. Promote it:
   - add `./skills/<category>/<name>` to `.claude-plugin/plugin.json` → `skills`;
   - add a bullet to the category in `README.md`.
3. Put tests in `tests/<name>/*.test.mjs` (`node:test`). They run with `npm test`.
4. Run `npm test`. `scripts/check-skills.mjs` fails on any layout, frontmatter, plugin or catalog mismatch.
5. Add an entry to `CHANGELOG.md` (`### Minor Changes` / `### Patch Changes`, **Breaking:** where it applies).
6. To release, set the same `version` in `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `package.json`, the top `CHANGELOG.md` heading and any `VERSION` constant in a skill's `scripts/` (e.g. `archimaps.mjs`), then tag `vX.Y.Z`. `npm test` fails if they disagree. Pushing the tag publishes the GitHub Release (`.github/workflows/release.yml`).

Issues and ideas are judged against `SCOPE.md`; contributor rules are in `CONTRIBUTING.md`; use the terms defined in `GLOSSARY.md` in code comments, docs and changelog entries.
