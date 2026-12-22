# Example: Toolshed

Full Archimaps output for the [`tests/archimaps/fixtures/fullstack`](../../../tests/archimaps/fixtures/fullstack) fixture: an invented Next.js application in which neighbours borrow tools. It has one unit, so it shows the **implementation level**: what Archimaps says about the code inside an application. For communication between services, see [Shopfront](../shopfront/).

## Files

| File | Contents |
|---|---|
| `.archimaps/index.html` | The map, with its Guide. Open it in a browser; it works offline. |
| `.archimaps/model.json` | Validated model: 17 components (6 modules, 5 business areas), 21 relations, 2 use cases, 1 lifecycle, no open risks. |
| `.archimaps/architecture.md` | The overview an agent loads instead of exploring the code (≈ 2k tokens here). |
| `.archimaps/analysis.json` | The analyst's semantic pass: guide, areas, rules, cautions, use cases, lifecycle, environment variables. |

## Direct links

- `index.html`: the modules of the application, with the Guide
- `index.html#view=service`: the business areas and the imports between them
- `index.html#view=dataflow&usecase=usecase:borrow-a-tool`: "Borrow a tool", as a sequence diagram
- `index.html#view=dataflow&request=ACTION returnTool`: what one request goes through
- `index.html#view=dataflow&board=entities`: the tables and their keys
- `index.html#view=dataflow&board=lifecycle:tool-status`: the states of a tool

## What the example shows

- **What only reading the code reveals.** The row lock covers the tool, not the member, so two simultaneous loans of different tools can pass the limit of three. Without `REMINDERS_TOKEN`, the reminders endpoint opens instead of closing. Both are cautions, with the line that shows them.
- **Areas are the analyst's; the arrows are measured.** Returning imports Borrowing once, because the late fee reuses its definition of late.
- **A test is not a dependency.** `late-fee.test.ts` imports the database, and `domain` still has no arrow to `db`.
- **A use case is a reading path.** It cites the lines worth reading in the order they run, including the database index that has the last word.

## How to regenerate

```bash
npm run example:archimaps   # from the collection root
```
