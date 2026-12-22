# Contributing

Read [SCOPE.md](SCOPE.md) first: every issue and pull request is judged against it. Use the terms in [GLOSSARY.md](GLOSSARY.md) (component, relation, evidence, confidence…) so reports are unambiguous.

## Where each request goes

New issues open with a form for each case below.

| You have… | Open |
|---|---|
| A bug: a skill did something wrong | An issue with the agent, the request you made, what happened, and what you expected. For Archimaps, include the CLI version (`--help`) and the smallest repository layout that reproduces it, with secrets removed. |
| A detector that missed something, or a false positive | A **Detector** issue with a minimal snippet of the file (manifest, compose, client call) and the fact you expected. |
| An idea for an existing skill | An issue that describes the failure you observed, not only the feature. |
| A new skill | An issue first, so we can agree it fits the collection before you write it. |
| A question | A **Question** issue. |

## Repository layout

```
.claude-plugin/           # plugin manifest (promoted skills) and marketplace catalog
agents/                   # plugin subagents (Claude Code)
skills/<category>/<skill> # one folder per skill: only what gets installed
  engineering/            # promoted skills
  in-progress/            # beta: kept out of the plugin and the catalog
  deprecated/             # no longer maintained
tests/<skill>/            # tests and fixtures
examples/<skill>/         # sample outputs
docs/<skill>/             # images and long-form documentation
scripts/check-skills.mjs  # validates layout, frontmatter, plugin, catalog and versions
```

To create a new skill, follow the conventions in [AGENTS.md](AGENTS.md).

## Development

```bash
npm test         # validates the layout and runs every skill's tests
npm run check    # layout validation only
```

## Pull requests

Open an issue before a non-trivial pull request. Small fixes (typos, a catalog entry with its test) can go straight to a pull request. Every pull request must:

- follow the layout and rules in [AGENTS.md](AGENTS.md): runtime files only inside the skill folder; tests, fixtures and examples outside it; no install step;
- add or update tests in `tests/<skill>/`. A detector change needs at least one **negative** assertion: what must not be detected;
- pass `npm test` (layout check plus every skill's tests);
- add an entry under a new top section of [CHANGELOG.md](CHANGELOG.md) when behaviour changes. Use `### Minor Changes` for features and `### Patch Changes` for fixes, and mark anything that breaks existing behaviour with **Breaking:**.
- contain no secrets or personal data, including in fixtures and examples.

## Releasing (maintainers)

1. Move the changelog entries under a new version heading.
2. Set the same version in `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `package.json` and any `VERSION` constant in a skill's `scripts/` (such as `skills/engineering/archimaps/scripts/archimaps.mjs`). `npm test` fails if any of them, or the changelog's top entry, disagree.
3. Tag `vX.Y.Z` and push the tag. The Release workflow (`.github/workflows/release.yml`) checks that the tag matches the version, runs `npm test`, and publishes a GitHub Release with that version's changelog section.

## Triage (maintainers)

Every new issue gets `needs-triage`. After you ask a question in an issue, add `needs-info`: a workflow closes the issue 14 days later if nobody replies, and a reply moves it back to `needs-triage`. The labels the forms and workflows use are `bug`, `detector`, `enhancement`, `question`, `needs-triage` and `needs-info`.

## Issues written with AI

AI-assisted issues are welcome if they stay useful:

- one problem per issue;
- put the reproduction first, then a short explanation;
- no pasted specs, transcripts or rewritten `SKILL.md` files. Describe the change, and link a branch if you have one;
- check the issue belongs here, and not in the agent's or harness's own repository.
