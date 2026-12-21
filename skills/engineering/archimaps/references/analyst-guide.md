# Archimaps analyst guide

You are doing the **semantic pass** of Archimaps. The deterministic scanner has already produced a base model with hard facts. Your job is to add what only reading the code can reveal, **without ever weakening the evidence standard**:

- what each unit is responsible for;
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
   - Optionally set `layer` on modules when the naming heuristic was wrong.
3. **Hunt for what the scanner cannot see.** Typical misses:
   - HTTP clients wrapped in a helper (`apiClient.get(...)`), generated SDKs (OpenAPI/gRPC stubs), GraphQL clients;
   - message destinations defined in constants or config classes;
   - ORMs whose engine is chosen in config;
   - service discovery (Consul, Eureka, k8s DNS names assembled in code);
   - webhooks received from SaaS (inbound calls from an external API);
   - scheduled jobs (cron annotations, Celery beat, `@Scheduled`), CLI entry points;
   - cloud resources used via SDK but defined outside the repo.
4. **Check suspicious base items.** Suppress a scanner item only when you have read code proving it is wrong: a dead file, a test helper, a commented-out integration. Give the reason.
5. **Name the important flows** (2–6 usually suffice), e.g. "Checkout", "User sign-up", "Nightly report". A flow is an ordered list of **relation ids** that exist in the model (base or your overlay).
6. **Record risks** you can prove from the code (see [Risks](#risks)). `node <cli> query risks` lists what the scanner already found; do not repeat those.
7. **Record unknowns** you could not resolve, with the file that raised the question.
8. Run `node <cli> seal`. It rewrites your evidence in canonical form and prints:
   - **filled**: the text of each line you cited without a snippet. Check that each one really proves its claim; a wrong line number shows up here.
   - **relocated**: snippets found up to 3 lines away from the cited line (the line was corrected).
   - **unmatched**: evidence that matches nothing; `build` will drop it. Fix the line or the snippet.
9. Run `node <cli> build`, then `node <cli> query validation`. If an item you added was downgraded or rejected, your evidence was wrong. Fix it or accept the downgrade. Never "fix" a downgrade by removing the rationale or inventing a line.
10. Return a short report:
   - what you added, changed and suppressed;
   - the flows;
   - the risks you added, with their severity;
   - the remaining unknowns;
   - the validation result.

Budget: favour breadth (every unit annotated) over depth (every function read). Use Grep and Glob to find call sites, and Read with offsets for large files. Never Read `.archimaps/model.json` or `index.html`; use `brief` and `query` (`show`, `where <file>`, `dependents`, `validation`).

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

- `annotations` keys can be component ids or relation ids. Allowed fields: `responsibilities`, `description`, `layer`, `name`, `tech` (appended), `labels` (appended), `dataDescription`, `evidence` (appended).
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

- Linking `services/a` to `services/b` because the folders are siblings or the names match.
- Turning a shared-library import into a runtime call.
- Marking something `confirmed` with only a README sentence as evidence. Docs describe intent: use `inferred`, cite the doc and say so.
- Copying secrets or `.env` values into snippets or descriptions.
- Rewriting the whole base model in the overlay. Add and annotate; do not duplicate.
- A risk from general advice ("should add rate limiting") with no line that shows the problem. Or a severity raised to get attention.
