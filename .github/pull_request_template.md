## What and why

<!-- Link the issue this closes (Closes #123). Small fixes, like a typo or a catalog entry with its test, don't need one. -->

## Checklist

- [ ] Follows [AGENTS.md](../AGENTS.md): only runtime files inside the skill folder, with tests, fixtures and examples outside it, and no install step.
- [ ] Tests added or updated in `tests/<skill>/`. A detector change includes at least one **negative** assertion.
- [ ] `npm test` passes.
- [ ] [CHANGELOG.md](../CHANGELOG.md) has an entry if behaviour changed (`### Minor Changes` / `### Patch Changes`, with **Breaking:** where it applies).
- [ ] No secrets or personal data, including in fixtures and examples.
