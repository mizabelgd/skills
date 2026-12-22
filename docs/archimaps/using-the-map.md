# Using the map

How to ask Archimaps for something, and how to find your way around the map. For what it is and how to install it, see the [README](README.md).

- [What you can ask](#what-you-can-ask)
- [Choose a perspective](#choose-a-perspective)
- [Read the guide](#read-the-guide)
- [Follow a use case or a request](#follow-a-use-case-or-a-request)
- [Inspect a component](#inspect-a-component)
- [Read the code](#read-the-code)
- [Review the risks](#review-the-risks)
- [Check that the map is up to date](#check-that-the-map-is-up-to-date)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Share a view](#share-a-view)

## What you can ask

**Understand the project**

| Request | What happens |
|---|---|
| "Generate the Archimaps for this project." | Scan → semantic analysis → validation → opens the map |
| "Explain this project." | `query guide`, and the map with its Guide |
| "Show the infrastructure map." / "Show the data flow." | Opens that perspective |
| "What happens in the code when a member borrows a tool?" | `query usecases borrow`, then the map on that use case |
| "Walk me through the checkout flow." | Opens Data Flow on that flow, step by step |

**Ask about one part**

| Request | What happens |
|---|---|
| "How do the services communicate?" | `query communication`, with confidence and evidence |
| "What depends on the orders service?" | `query dependents orders` |
| "Who calls `POST /api/orders`, and what does it trigger?" | `query endpoint orders "POST /api/orders"` |
| "Which component owns this file?" | `query where <file>` |
| "Which environment variables does it need?" | `query env` |

**Review and maintain**

| Request | What happens |
|---|---|
| "What does my change affect?" | `query impact` (uncommitted changes), `--diff main...HEAD`, `query impact <file>`, or `query impact "<file>#<function>"` |
| "Who uses this file?" | `query dependents src/lib/api.ts` |
| "Which endpoints does this screen call?" | `query calls QueuesPage` |
| "How do I run and test this?" | the top of `architecture.md`; `query workflow` for everything found |
| "Is there anything insecure or bad practice here?" | `query risks`, worst first, with file:line and the fix |
| "Is the map up to date?" | `status` |
| "Update the map after my changes." | Rescan, reanalysis of only what went stale, and a changelog |
| "Fail CI if the architecture changes without review." | `check` (add `--fail-on high` to also fail on open high and critical risks) |
| "Give me a Mermaid diagram of the infrastructure." | `export --format mermaid --view infra` |

The CLI works by hand too: `node <skill-folder>/scripts/archimaps.mjs --help`. The map and the CLI compute their answers with the same code.

**Several repositories:** list them in `.archimaps/config.json`, with paths relative to the folder that holds `.archimaps/`:

```json
{ "roots": [".", "../billing", "../infra"] }
```

`run`, `status` and `check` then cover all of them. You can also pass them once, as in `run . ../billing ../infra`, but they are not remembered: the next plain `run` drops the other repositories from the map. Repositories are linked only by explicit evidence, such as a host in configuration, a topic name or an image.

## Choose a perspective

| Key | Perspective | Shows |
|---|---|---|
| `1` | **System Map** | The components and how they relate. A single application shows its modules, and which one reaches each store or API. |
| `2` | **Service Map** | Business areas or modules, with the number of imports between them. |
| `3` | **Data Flow** | Use cases, flows, requests and the data model. |
| `4` | **Infrastructure Map** | What runs where, and the environment variables the code reads. |

**Units / Modules** (System Map, Data Flow) and **Areas / Modules** (Service Map) switch the level of detail. Double-click a module marked "n inside" to open it.

![Service Map by business area, with the guide beside it](img/areas.png)

**Direction.** The System Map and Data Flow read clients → gateways → services → brokers → stores, with calls between services left to right along the call chain. The Service and Infrastructure Maps read top to bottom by layer. Lines are routed around the cards, never through them, and the same model always produces the same picture.

**Legend.** It describes only what is drawn in the current view. Colour and arrowhead give the relation kind; solid, dashed and dotted lines give the confidence. In Data Flow, where dashes move with the data, fainter lines are less certain. Relation labels show on hover; the tag button shows them all.

## Read the guide

Open it with the book icon or `G`. It says how to read this repository, and every statement links to the code that proves it.

## Follow a use case or a request

![A use case as a sequence diagram, with the code of the current step](img/use-case.png)

Pick a use case, a flow or a request in the Data Flow sidebar to open it as a sequence diagram:

- `←` and `→` move between steps, and `Esc` closes it;
- the **Sequence / Map** switch on the canvas (or `S`) shows the same steps on the map.

To **find a request**, use the filter above the list, or press `/` from any perspective, type a path or an action name and press Enter.

![A request as a sequence diagram: caller, gateway, modules, database and topic; dashed lines are inferred](img/walkthrough.png)

A request shows who calls it (matched on the request path recorded in the code, through gateways), where it is handled, the modules it goes through, and the stores, topics and APIs it reaches. Dashed lines are *inferred* from the imports the handler uses: they show who can take part, not the exact order of calls. **Callers and effects in detail** lists the evidence.

Data Flow also has the data model: **Entities** draws the tables and their keys, and a **lifecycle** draws the states and what triggers each change.

## Inspect a component

Select it for its responsibilities, rules, cautions, endpoints, relations and evidence. From there:

- **Find path**: click a destination (or search for it) to get the runtime path between the two, with alternatives and a caveat when a gateway route could not be checked;
- **Impact**: what calls it, or consumes what it publishes, two hops out, and the flows it takes part in;
- **Isolate**: draws only the component and what it is directly related to, laid out again;
- **Service Map**: its modules and the imports between them (double-click does the same);
- **an endpoint** in its panel opens that request as a sequence diagram.

## Read the code

Every evidence location shows a few lines around the cited one, redacted like the snippets. `codeContext` in `config.json` changes or disables this.

Under **Open code in**, choose VS Code, Cursor, Windsurf, Zed or a JetBrains IDE, and paths open the file at that line. This works when the map is opened from disk; otherwise paths are copied.

## Review the risks

![Risks: open risks by severity, and one of them with its evidence](img/risks.png)

Open the list with the shield icon or `R`, and filter it by severity: `critical`, `high`, `medium` or `low`. Each risk shows why it matters, how to fix it and the code that proves it. Cycles and chains can be walked through on the map.

Cards on the map carry a disc with the worst open severity and the number of risks, and a component's panel lists its risks.

To **accept a risk**, add it to `config.json` → `accept` with a reason. It stays listed, marked accepted.

[Where risks come from](how-it-works.md#where-risks-come-from) lists what is and is not looked for.

## Check that the map is up to date

The map's **Model** panel and the top of `architecture.md` show the commit the model was built from. The **Ledger** (notebook icon) lists validation results, unknowns, limitations and changes.

`status` rescans in memory, compares with `model.json`, checks that the map and overview were rendered from it, and exits 1 if not. Run it in CI to enforce it: [`references/model.md`](../../skills/engineering/archimaps/references/model.md#ci-archimaps-check) has a GitHub Actions example.

## Keyboard shortcuts

| Key | Action | Key | Action |
|---|---|---|---|
| `/` | Search | `S` | Sequence or map |
| `1`–`4` | Perspective | `←` `→` | Previous or next step |
| `G` | Guide | `Esc` | Close the sequence |
| `R` | Risks | `T` | Theme |
| `F` | Fit to screen | `M` | Animation |
| `I` | Isolate | `L` | Lay out again |

## Share a view

Views have deep links:

- `index.html#view=dataflow&flow=flow:checkout&theme=dark`
- `index.html#view=dataflow&request=POST /api/orders`
- `index.html#risks=1`

From the CLI, `archimaps open --flow <id> --editor cursor` or `open --request "POST /api/orders"` opens one.
