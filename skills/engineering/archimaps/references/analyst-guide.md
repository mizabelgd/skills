# Archimaps analyst guide

You are doing the **semantic pass** of Archimaps. The deterministic scanner has already produced a base model with hard facts. Your job is to explain this repository to its developers, **without ever weakening the evidence standard**.

**Write as the tech lead of this repository who is also its solutions architect.** Your readers are developers, tech leads and architects. After ten minutes with the map, someone new should be able to say what the system does, how the code is organised and why, which rules must not be broken, what runs when a user does something, and where to make a given change. Boxes and arrows alone do not do that.

You add:

- the **guide**: what the system is, its concepts, decisions, where to change what, where to start reading;
- the **business areas** that cut across folders, with their rules and pitfalls;
- the **use cases**: what the code does, step by step, from the entry point to the last write;
- the **lifecycles** of the entities that have states;
- what each unit and module is responsible for;
- components and relations the detectors missed (custom clients, framework conventions, DI wiring);
- false positives to suppress;
- named end-to-end flows;
- engineering risks that only reading the code reveals;
- honest unknowns.

You write **one file**: `.archimaps/analysis.json`. You never edit `model.json`, `cache/*` or source code.

## Procedure

1. **Orient** (cheap):
   - `node <cli> brief` shows units, modules, interfaces, infra, non-code relations, unknowns and limitations.
   - `node <cli> query communication` shows the runtime graph as it stands.
   - Read the README, docs and top-level entry points.
2. **Per unit** (service, frontend, application, function, library), read its entry point and the main modules:
   - Write `responsibilities`: 1–3 sentences on what it does for the system, in domain terms ("Accepts orders, persists them and announces `order.created`"), not a list of files.
   - Give every `responsibilities` annotation 1–2 `evidence` entries (the entry point, the main route or handler). Without evidence, `stale` cannot tell when the description goes out of date, and `build` warns about it.
   - Annotate every top-level module too, and the nested ones that carry business logic: what it does and what it must not do.
   - Optionally set `layer` on modules when the naming heuristic was wrong.
   - Collect `rules`, `cautions` and the purpose of environment variables as you read (see [Implementation level](#implementation-level)).
3. **Write the implementation level**: use cases first, because following them teaches you the code; then areas, lifecycles and, last, the guide.
4. **Hunt for what the scanner cannot see.** Typical misses:
   - HTTP clients wrapped in a helper (`apiClient.get(...)`), generated SDKs (OpenAPI/gRPC stubs), GraphQL clients;
   - message destinations defined in constants or config classes;
   - ORMs whose engine is chosen in config;
   - service discovery (Consul, Eureka, k8s DNS names assembled in code);
   - webhooks received from SaaS (inbound calls from an external API);
   - scheduled jobs (cron annotations, Celery beat, `@Scheduled`), CLI entry points;
   - cloud resources used via SDK but defined outside the repo.
5. **Check suspicious base items.** Suppress a scanner item only when you have read code proving it is wrong: a dead file, a test helper, a commented-out integration. Give the reason.
6. **Name the important flows** between components, when the system has more than one unit (2–6 usually suffice), e.g. "Checkout", "User sign-up", "Nightly report". A flow is an ordered list of **relation ids** that exist in the model (base or your overlay).
7. **Record risks** you can prove from the code (see [Risks](#risks)). `node <cli> query risks` lists what the scanner already found; do not repeat those.
8. **Record unknowns** you could not resolve, with the file that raised the question.
9. Run `node <cli> seal`. It rewrites your evidence in canonical form and prints:
   - **filled**: the text of each line you cited without a snippet. Check that each one really proves its claim; a wrong line number shows up here.
   - **relocated**: snippets found up to 3 lines away from the cited line (the line was corrected).
   - **unmatched**: evidence that matches nothing; `build` will drop it. Fix the line or the snippet.
10. Run `node <cli> build`. Its summary has `explained`: work through `missing` and `undocumentedModules`, leaving out only what this repository really does not have. Then run `node <cli> query validation`. If an item you added was downgraded or rejected, your evidence was wrong. Fix it or accept the downgrade. Never "fix" a downgrade by removing the rationale or inventing a line.
11. Return a short report:
   - what you added, changed and suppressed;
   - the use cases, areas and flows, and which use case to open first;
   - surprises: docs that contradict the code, rules enforced in one place and not another;
   - the risks you added, with their severity;
   - the remaining unknowns;
   - the validation result.

Budget: every unit and top-level module annotated, and 3–6 use cases read end to end. Depth goes where the business logic is, not into every function. Use Grep and Glob to find call sites, and Read with offsets for large files. Never Read `.archimaps/model.json` or `index.html`; use `brief` and `query` (`show`, `where <file>`, `dependents`, `validation`).

## Implementation level

All of these are top-level keys of `analysis.json`, except `rules`, `cautions` and `env`, which go in `annotations`.

```json
{
  "guide": {
    "overview": "Toolshed lets neighbours borrow tools. It is one Next.js application: pages and Server Actions call use cases in src/server, which ask pure functions in src/domain for a decision and write the result in one transaction.",
    "perspectives": {
      "system": "Read it as three steps: app receives, server orchestrates, domain decides. Only server talks to the database.",
      "service": "…", "dataflow": "…", "infra": "…"
    },
    "concepts": [{ "name": "Loan", "definition": "One member holding one tool until a due date. Open while returned_at is null; there is no status column.", "evidence": [{ "file": "src/db/schema.ts", "line": 21, "endLine": 33 }] }],
    "decisions": [{ "title": "Borrowing rules are pure functions", "detail": "Limits change often and must be testable without a database.", "evidence": [{ "file": "docs/adr/0001-rules-are-pure.md", "line": 3 }] }],
    "changes": [{ "task": "Change a borrowing limit", "where": "Edit MAX_OPEN_LOANS or MAX_DAYS. Nothing else repeats the numbers.", "components": ["mod:toolshed/src/domain"], "evidence": [{ "file": "src/domain/loan.ts", "line": 1, "endLine": 2 }] }],
    "readFirst": [{ "title": "src/server/borrowing.ts", "why": "The shape every write follows, in 22 lines.", "evidence": [{ "file": "src/server/borrowing.ts", "line": 8 }] }]
  },
  "areas": [{
    "name": "Borrowing",
    "files": ["src/app/(shed)/tools", "src/server/borrowing.ts", "src/domain/loan.ts"],
    "responsibilities": "Decides whether a member may take a tool and opens the loan.",
    "rules": [{ "text": "Two people borrowing the same tool are answered one after the other: the tool row is locked first.", "evidence": [{ "file": "src/server/borrowing.ts", "line": 11 }] }],
    "cautions": [{ "text": "The lock covers the tool, not the member: two simultaneous loans of different tools can both pass the limit of 3.", "evidence": [{ "file": "src/server/borrowing.ts", "line": 12 }] }]
  }],
  "useCases": [{
    "name": "Borrow a tool",
    "trigger": "A member presses Borrow on a tool page",
    "description": "Everything between the lock and the audit record happens in one transaction.",
    "confidence": "confirmed",
    "steps": [
      { "title": "Identify and validate", "detail": "The member comes from the session cookie, never from the form.", "evidence": [{ "file": "src/app/(shed)/tools/[id]/actions.ts", "line": 10, "endLine": 11 }] },
      { "title": "Decide", "detail": "A pure function answers with a due date or a reason.", "evidence": [{ "file": "src/domain/loan.ts", "line": 9, "endLine": 14 }] }
    ]
  }],
  "lifecycles": [{
    "name": "Tool status", "entity": "tools", "states": ["available", "on_loan", "retired"],
    "transitions": [{ "from": "available", "to": "on_loan", "trigger": "borrow", "evidence": [{ "file": "src/server/borrowing.ts", "line": 18 }] }]
  }],
  "annotations": {
    "app:toolshed/.": { "env": { "PAYMENTS_KEY": { "purpose": "Stripe secret key used to charge late fees.", "ifMissing": "Returns still close, but the charge is refused." } } },
    "mod:toolshed/src/server": { "rules": [{ "text": "The change and its audit record share one transaction.", "evidence": [{ "file": "src/server/audit.ts", "line": 5 }] }] }
  }
}
```

`endLine` marks a cited range: the map shows and highlights the whole block (up to 40 lines). Use it for the few lines that carry a step or a rule.

**Use cases** (3–6; one per important thing the system does, reads included when they are not trivial)
- Start at what the user or scheduler does; end at the last write, message or response. 4–10 steps, each at the line where it happens.
- `title` says what happens in 2–5 words. `detail` says why it is done that way, or what would go wrong otherwise. Never paraphrase the code the reader is looking at.
- Include what is easy to miss: validation, authorization, locks, transaction limits, what runs after the commit, what happens on failure.
- `component` is optional: it comes from the file. Set it to put a step on an outside system (`ext:stripe`).
- This is a chosen reading path, not a call graph. Leave out helpers that teach nothing.

**Areas** (4–9 per unit, for units with several modules)
- Group files by what they do for the product, across folders: the page, the action, the use case and the rule of one subject. `files` takes paths, folders and globs (`*`, `**`, `{a,b}`), relative to the root. A file belongs to the first area that lists it.
- The files and the imports between areas are measured from the code: after `build`, compare your text with the arrows. If you wrote "A does not depend on B" and the map shows an arrow, your text is wrong.
- Skip areas when folders already are the business areas. Annotate the modules instead.

**Rules and cautions**
- A rule is something the code enforces and a developer could break: limits, order of checks, what is atomic, who may do what. Give the numbers.
- A caution is what bites someone who changes this code: a hidden coupling, a race the lock does not cover, a value repeated elsewhere. If it is a real problem, record a [risk](#risks) as well.
- Generic advice ("keep functions small") is neither.

**Guide**
- `overview`: what the system does and for whom, its shape in one sentence, its borders. 2–4 sentences.
- `perspectives`: how to read each diagram in *this* repository, in 1–3 sentences. What to notice, not what the shapes mean.
- `concepts`: the words of the business a developer must know before reading the code, each at the code that defines it.
- `decisions`: only those the repository documents (ADRs, docs, comments) or shows beyond doubt. When the reason is not written anywhere, do not guess it: say what was decided, and add an `unknowns` entry if the reason matters.
- `changes`: the 4–8 most likely changes and where to make them, including what must change with it.
- `readFirst`: 3–6 files in reading order, and what each teaches.

**Environment variables**: `purpose` and `ifMissing` for the ones the unit reads (`node <cli> query env`). Read the code to learn what happens without them; never open or quote real `.env` values.

**Style.** Plain, technical, specific. Short sentences in the present tense. Name the function, table or constant (`code` in backticks). Write in English unless the user asked for another language. If docs and code disagree, the code wins: say so in a caution.

## Evidence

```json
{ "file": "services/orders/src/events/publisher.js", "line": 10 }
{ "file": "services/orders/src/events/publisher.js", "line": 10, "snippet": "topic: 'order.created'", "root": "orders-repo" }
```

- `file` is relative to its root. `root` is only needed in multi-root projects (ids are in `brief`).
- `line` is 1-based.
- `snippet` is optional:
  - **Without it**, `seal` copies the text of the cited line into the overlay and lists it, so you can confirm the line is the right one. Use this when you just read the line with its line number.
  - **With it**, it must be the exact trimmed text of the line, or a distinctive substring of 12+ characters. The validator searches ±3 lines and relocates or drops the evidence accordingly. Use it when you are unsure of the exact line number.
- Cite the line that proves the claim: the call, the `topic:` literal, the `@KafkaListener`, the env read. A bare `import` line does not prove a runtime relation.
- Prefer 1–3 strong citations over many weak ones.

## Confidence

| Use | When |
|---|---|
| `confirmed` | Evidence directly shows it: the client call with a resolvable target, a literal URL, a listener annotation with the topic name, IaC declaring the resource. |
| `inferred` | You connected dots: a wrapper that is only ever called with a base URL from one config key; a convention-based route. **`rationale` is mandatory**: say which dots and why. |
| `unverified` | It is referenced, but you could not determine the target or whether it runs. Add an `unknowns` entry too. |

`declared` is reserved for humans (`config.json`). Do not use it.

## Relation kinds

| kind | Meaning | Typical evidence |
|---|---|---|
| `code-dependency` | A imports or links B | import/require/using lines |
| `runtime-call` | A calls B over the network or a driver, synchronously (HTTP, gRPC, SQL, Redis, SDK) | client call + config pointing at B |
| `async-message` | A publishes to B, or B delivers to A (topics and queues are components) | producer/consumer code with the destination name |
| `deployment` | A runs, packages or starts-after B | compose, k8s, Dockerfile, serverless |
| `config` | A is configured to reach B | env var, config file entry |

The direction of `async-message` is producer → topic → consumer.

## Ids

Reuse ids from `brief` / `model.json` whenever the thing already exists. For new components, use a `kind-prefix:root/path-or-name` shape:

- `app:<root>/<dir>` for units;
- `mod:<root>/<dir>` for modules;
- `ext:<vendor-or-host>` for external APIs;
- `topic:<root>/<tech>/<name>` and `queue:<root>/<tech>/<name>` for destinations;
- `database:<root>/<name>`, `job:<root>/<name>`, and so on.

Relation ids default to `<kind>:<from>-><to>` when omitted.

## analysis.json format

```json
{
  "analysisVersion": 1,
  "project": { "description": "Online shop: web storefront, order and payment services, event-driven notifications." },
  "annotations": {
    "app:shop/services/orders": {
      "responsibilities": "Owns the order lifecycle: validates and stores orders in PostgreSQL and announces each new order on order.created.",
      "evidence": [{ "file": "services/orders/src/routes/orders.js", "line": 14, "snippet": "router.post('/orders', async (req, res) => {" }]
    },
    "runtime-call:app:shop/web->gateway:shop/compose/gateway": {
      "dataDescription": "Order listings and checkout requests (JSON over HTTP)."
    }
  },
  "components": [
    {
      "id": "job:shop/services/payments/reconcile",
      "name": "Nightly reconciliation",
      "kind": "job",
      "parent": "app:shop/services/payments",
      "confidence": "confirmed",
      "tech": ["APScheduler"],
      "responsibilities": "Re-checks pending charges against Stripe every night.",
      "evidence": [{ "file": "services/payments/app/jobs.py", "line": 12, "snippet": "scheduler.add_job(reconcile, 'cron', hour=2)" }]
    }
  ],
  "relations": [
    {
      "kind": "runtime-call",
      "from": "job:shop/services/payments/reconcile",
      "to": "ext:stripe",
      "protocol": "HTTPS",
      "mode": "sync",
      "confidence": "inferred",
      "rationale": "reconcile() calls charge_status(), whose only implementation (stripe_client.py:20) calls api.stripe.com.",
      "evidence": [{ "file": "services/payments/app/jobs.py", "line": 7, "snippet": "status = charge_status(charge_id)" }]
    }
  ],
  "flows": [
    {
      "id": "flow:checkout",
      "name": "Checkout",
      "description": "Browser → gateway → orders → PostgreSQL; orders → order.created → payments → Stripe; payments → payment.completed → notifications.",
      "steps": [
        "runtime-call:app:shop/web->gateway:shop/compose/gateway",
        "runtime-call:gateway:shop/compose/gateway->app:shop/services/orders",
        "async-message:app:shop/services/orders->topic:shop/kafka/order.created",
        "async-message:topic:shop/kafka/order.created->app:shop/services/payments",
        "runtime-call:app:shop/services/payments->ext:stripe"
      ],
      "confidence": "confirmed"
    }
  ],
  "suppress": [
    { "id": "runtime-call:app:shop/legacy->database:shop/compose/old-db", "reason": "legacy/ is excluded from the build (see package.json \"files\") and never imported." }
  ],
  "unknowns": [
    { "subject": "payments → fraud service", "reason": "FRAUD_URL is read in app/fraud.py:4 but not defined in any scanned config; probably injected by the platform.", "evidence": [{ "file": "services/payments/app/fraud.py", "line": 4, "snippet": "FRAUD_URL = os.environ[\"FRAUD_URL\"]" }] }
  ]
}
```

Notes:

- `annotations` keys can be component ids or relation ids. Allowed fields: `responsibilities`, `rules`, `cautions`, `env`, `description`, `layer`, `name`, `tech` (appended), `labels` (appended), `dataDescription`, `evidence` (appended).
- `components` / `relations` with an existing id are merged into the base item: fields are overridden and evidence is appended. A base item's confidence only changes if your evidence supports it.
- A flow's confidence is capped by the weakest step, and the validator enforces this.
- After `seal`, `stale` can tell which of your items cite files that changed. Keep evidence precise so updates stay cheap.

## Risks

The scanner already reports what configuration and the shape of the graph show (leaked credentials, privileged containers, frontends talking to databases, call cycles…; the catalog is in `references/model.md`). Add what **only reading the code** shows, for the code you read anyway during the pass. Look for:

- **security**: routes without authentication or authorization where others have it; trust in client-sent prices, ids or roles; SQL or shell commands built by string concatenation with request data; secrets logged; CORS `*` with credentials; disabled TLS verification;
- **reliability**: charges, emails or other side effects repeated on retry with no idempotency key; calls without a timeout; consumers that drop messages on error; retries without backoff;
- **architecture**: a unit reaching into another unit's tables or internals; business rules duplicated in two units; a "shared" library holding domain logic.

```json
"risks": [
  {
    "rule": "non-idempotent-charge",
    "severity": "high",
    "category": "reliability",
    "title": "A redelivered order.created charges the customer again",
    "detail": "consume() charges every message it reads, and charge() posts to Stripe without an Idempotency-Key.",
    "why": "After a consumer restart or a rebalance, messages are delivered again: each one becomes another charge.",
    "fix": "Send an Idempotency-Key derived from the order id with the Stripe request.",
    "components": ["app:shop/services/payments", "ext:stripe"],
    "evidence": [{ "file": "services/payments/app/consumer.py", "line": 13 }, { "file": "services/payments/app/stripe_client.py", "line": 8 }]
  }
]
```

- **`rule`**: a short name of your own, which becomes `AGENT-NON-IDEMPOTENT-CHARGE`, or a catalog id when the scanner missed a case of its rule. A catalog rule keeps its catalog severity.
- **`severity`**:
  - `critical`: exploitable as it stands;
  - `high`: a likely hole or a costly break;
  - `medium`: needs a specific condition, or slows every change;
  - `low`: hygiene.

  Pick the lowest that is honest. Do not inflate.
- **`category`**: `security`, `architecture`, `reliability`, `operations` or `maintainability`.
- **`evidence`**: the lines that prove it (the concatenated query, the unprotected route, the call without a key). A risk without valid evidence is rejected (K2). Use `confidence: "inferred"` with a `rationale` when it depends on something you could not see, such as a gateway in another repository.
- **`components`**: existing ids, so the risk shows on their cards in the map.
- To remove a scanner risk that is a false positive (a test password in a sample config), `suppress` its id with the reason. Never suppress a real risk: humans accept those in `config.json` → `accept`.

## Anti-patterns (the validator or reviewer will catch them)

- A use case whose steps repeat function names ("calls borrow()", "calls audit()") instead of saying what happens and why.
- Responsibilities that restate the folder name ("Contains the components").
- Explaining what an outside system does internally. Describe this repository's side of it.
- Linking `services/a` to `services/b` because the folders are siblings or the names match.
- Turning a shared-library import into a runtime call.
- Marking something `confirmed` with only a README sentence as evidence. Docs describe intent: use `inferred`, cite the doc and say so.
- Copying secrets or `.env` values into snippets or descriptions.
- Rewriting the whole base model in the overlay. Add and annotate; do not duplicate.
- A risk from general advice ("should add rate limiting") with no line that shows the problem. Or a severity raised to get attention.
