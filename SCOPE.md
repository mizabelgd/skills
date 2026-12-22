# Scope

What belongs in this collection, and how issues and ideas are judged. Read this before opening one.

## The bar

An idea, bug report or change request stays open when it:

- describes something **observed in a real session**: the request you made, what the agent did, and what you expected. Hypothetical improvements without an observed failure are closed;
- fits the skills' principles. For Archimaps, that means **evidence or nothing**: every component and relation cites a file and line, or is marked `inferred` (with a rationale) or `unverified`;
- works in **any agent** that reads the Agent Skills format, with only Node ≥ 18, Python 3 or a POSIX shell (see [AGENTS.md](AGENTS.md)).

It is closed when it:

- matches something under [Already decided](#already-decided);
- is better served by a setting (`.archimaps/config.json`), a declaration (`declare`) or a rule (`forbid`);
- only makes sense for one harness or one person's workflow. Put those in your own `AGENTS.md` / `CLAUDE.md`, or in a fork.

## By category

| Category | Issues |
|---|---|
| `skills/engineering/` | Judged against the bar. Bugs with a reproduction get priority. |
| `skills/in-progress/` | Judged against the bar. Expect breaking changes until a skill is promoted. |
| `skills/misc/` | Kept but not developed. Only fixes for breakage. |
| `skills/deprecated/` | Not maintained. Issues are closed. |
| New skills | Proposals are welcome as an issue that describes the repeated task and the failures you saw without the skill. |

## Already decided

### Archimaps

- **No guessed relations.** It never links components from folder proximity, name similarity, or a README sentence alone. Requests to "fill in" missing links without evidence are closed. The answer is an `unknowns` entry, a `declare` in `config.json`, or a detector that finds the real evidence.
- **Static analysis only.** It does not trace traffic, read live clusters, or call cloud APIs. Paths are reachability built from evidenced hops.
- **One offline HTML file.** No hosted viewer, network requests, telemetry or build step for the map.
- **No install step.** Dependencies are vendored with their licenses. Features that need `npm install` (or similar) at run time are out of scope.
- **Units, modules and areas are drawn; functions are not.** Function-level call graphs belong to code search and language servers. Use cases reach the implementation another way: the analyst picks the steps worth reading, and each cites its file and line.
- **The analysed repository only.** Outside systems appear at the border, at the code that reaches them. Archimaps does not explain their internals.
- **The analyst never edits code or `model.json`.** It writes only `.archimaps/analysis.json`, and the validator has the last word.

Ecosystem coverage (new frameworks, clients, IaC types) is **in** scope. See `skills/engineering/archimaps/references/detectors.md`. A catalog entry with a fixture and a negative test is the easiest contribution to accept.

## Unclear issues

An issue that is missing a reproduction or the observed behaviour gets one round of questions. If there is no reply after 14 days, it is closed. It can be reopened with the missing details.
