# Example: Shopfront

Full Archimaps output for the [`tests/archimaps/fixtures/microservices`](../../../tests/archimaps/fixtures/microservices) fixture:

| Part | Made of |
|---|---|
| `web` | React (Vite), calls the API through `VITE_API_URL` |
| `gateway` | NGINX: `/api/orders` → orders, `/api/payments` → payments |
| `orders` | Node/Express + PostgreSQL; publishes `order.created` to Kafka |
| `payments` | Python/FastAPI; consumes `order.created`, charges through Stripe, publishes `payment.completed`, caches status in Redis |
| `notifications` | Go; consumes `payment.completed` and queries orders over HTTP |
| `shared` | Formatting library, a code dependency only |

## Files

| File | Contents |
|---|---|
| `.archimaps/index.html` | The map. Open it in a browser; it works offline. |
| `.archimaps/model.json` | Validated model: 21 components, 35 relations and 5 flows, all `confirmed`, and 10 risks (5 high, 4 medium, 1 low). |
| `.archimaps/architecture.md` | The short overview an agent loads instead of exploring the code (≈ 1.5k tokens here). |
| `.archimaps/analysis.json` | The analyst's semantic pass: responsibilities, data descriptions, 3 named flows ("Checkout", "Browse orders", "Payment status lookup"), 1 genuine unknown (nothing starts the payments Kafka consumer) and 3 risks that only the code shows. |

## Direct links

- `index.html#view=dataflow&flow=flow:checkout`: the checkout flow, step by step
- `index.html#view=service&unit=app:microservices/services/orders`: the orders modules
- `index.html#view=infra`: Docker Compose
- `index.html#risks=1`: the risks, worst first
- `index.html#theme=dark`: dark theme

## What the example shows

- **orders and payments have no direct relation.** They sit in sibling folders but only communicate through Kafka, and that is what the map shows.
- **`shared` appears only as a code dependency.** An import does not become a runtime call.
- **Passwords appear nowhere.** The ones in `docker-compose.yml` are masked (`postgres://***:***@orders-db…`), and reported as two `high` risks.
- **Risks from three sources.** Detectors flag the compose passwords, the images without a non-root `USER` and the distroless image without a tag. The analyst adds three `high` risks that need the code: `POST /api/orders` stores the total the browser sent, no authentication protects the order endpoints, and a redelivered `order.created` charges the customer again (no Idempotency-Key).
- **Every relation cites the lines that support it.** For example, `orders → orders-db` cites the `pg` import, the read of `process.env.DATABASE_URL` and the compose line that defines `DATABASE_URL`.

## How to regenerate

```bash
npm run example:archimaps   # from the collection root
```

The command rescans and reapplies the existing `analysis.json`, validating it again.
