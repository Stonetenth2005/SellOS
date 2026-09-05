# SellOS

SellOS is an agentic commerce platform built for Razorpay's **AI Growth & Agentic Commerce** track. A shopper describes what they want in plain language; SellOS searches the catalogue across every registered merchant, negotiates a real offer through a Buyer Agent ↔ Merchant Agent exchange, verifies a deterministic spending authorization, and initiates payment through Razorpay — with a real merchant able to register their own store, catalogue, and negotiation policy through a separate console.

Everything a shopper sees is backed by a real HTTP call into a real pipeline: intent extraction, catalogue matching, negotiation, offer validation, order creation, authorization, and payment are all live, deterministic, or LLM-driven exactly where stated below — nothing is hardcoded or faked for the demo.

## What this is not

This project is explicit about its boundaries:

- **Not AP2 protocol compliance.** The authorization layer is described as "AP2-inspired" — it borrows the shape of a spending-constraint credential from the AP2 (Agent Payments Protocol) design, implemented as a symmetric HMAC-signed record. It does not implement SD-JWT, W3C Verifiable Credentials, OpenID4VP, or asymmetric mandate signing.
- **Not Razorpay Agentic Payments or UPI Reserve Pay.** Both are closed pilots with no public sandbox access at the time this was built.
- **Not headless/fully autonomous payment.** The execution rail is Razorpay Checkout. The agent reaches the payment step without a human clicking "Pay," but completing the actual charge still requires a human inside the Razorpay Checkout modal.

## Architecture: the golden path

```
Customer types a natural-language request
        │
        ▼
Intent extraction (LLM — language understanding only)
        │
        ▼
Deterministic intent validation (budget/quantity/currency bounds-checked,
never trusts the LLM's own claim of validity)
        │
        ▼
Cross-merchant catalogue discovery (searches every merchant with an active
policy; merchant selection is an OUTPUT of this step, never a shopper input)
        │
        ▼
Buyer Agent ⇄ Merchant Agent negotiation (bounded turn loop; the Merchant
Agent may only propose strategies its own merchant's policy allows)
        │
        ▼
Deterministic policy validation → Offer (frozen price/margin snapshot)
        │
        ▼
Order (created from the Offer's own frozen snapshot, never live product data)
        │
        ▼
AP2-inspired internal authorization layer (a pre-issued, HMAC-signed spending
constraint — signature, status, expiry, merchant, customer, agent, and budget
all checked deterministically; no LLM call anywhere in this gate)
        │
        ▼
Agentic Payment — PaymentRail.createPayment() (deterministic; creates a real
Razorpay order only after authorization passes)
        │
        ▼
Razorpay Checkout (still requires a human to complete the payment)
        │
        ▼
Razorpay webhook → the SOLE authority that can mark an Order CONFIRMED
```

Two things are true about every step above: the LLM is only ever used for language understanding (intent extraction) and for proposing negotiation terms — every economic decision (price, discount, budget ceiling, authorization, payment) is deterministic backend code that independently re-checks whatever the agents produced. And the webhook, not the payment-initiation step, is the only thing that can ever move an Order to `CONFIRMED`.

### Trust boundaries worth knowing

- A shopper never selects a merchant ID, a negotiation strategy, or a discount — those are either a discovery outcome (merchant) or the merchant's own configured policy (strategy/discount), enforced by the deterministic validator regardless of what an agent proposes.
- No client request can override an Order's amount, currency, merchant, or customer binding — every one of those is re-derived from persisted state (the Offer's frozen snapshot, the Order's own record) at every step, never trusted from a request body.
- The Razorpay key **secret**, the webhook secret, and the agent authorization secret never reach the browser — only the public Razorpay key ID does.

## The two perspectives

**Shopper** — describe what you want (product, budget, preferences); SellOS finds and negotiates the rest. A one-time "human authorization" step (a spending constraint, not a payment credential) unlocks the agentic payment step; everything else — which merchant, what strategy, what discount — is decided for the shopper, not by them.

**Merchant** — register a store (name, currency, business objective), configure the Agent Policy that bounds your own Merchant Agent (max discount, min margin, max bundle size, allowed strategies, approval requirements), add products, and watch a live activity feed of real negotiations against your store (`INTENT_RECEIVED → CATALOG_SEARCHED → PRODUCT_SELECTED → POLICY_CHECKED → OFFER_CREATED → OFFER_ACCEPTED → ORDER_CREATED`).

Both live in the same `public/demo.html`, toggled by a `Shopper | Merchant` switch.

## Tech stack

- **Runtime**: Node.js, TypeScript (strict), Express
- **Database**: MongoDB via Mongoose
- **LLM**: Groq (`groq-sdk`), behind a provider abstraction — the negotiation/intent-extraction code never depends on a specific vendor's SDK
- **Payments**: Razorpay SDK (Orders API + webhook signature verification)
- **Tests**: `node:test`, run against a real, disposable MongoDB database per test file
- **Frontend**: a single static `public/demo.html` — no build step, no framework

## Project structure

```
src/
├── config/       # env config + MongoDB connection
├── models/       # Mongoose schemas: Merchant, MerchantPolicy, Product, Customer,
│                 # Offer, Order, Payment, PaymentAuthorization, AuditEvent
├── services/     # business/domain logic — negotiation pipeline, catalogue search,
│                 # authorization, payment rail, webhook processing, merchant management
├── controllers/  # thin HTTP handlers — request parsing/shaping only
├── routes/       # route definitions
├── middleware/   # request logging, webhook signature verification, error handling
├── types/        # shared TypeScript contracts (decision contract, negotiation, payment rail)
├── seed/         # idempotent demo catalogue seed script
├── scripts/      # one-off diagnostics (test DB cleanup, smoke tests)
├── app/          # Express app setup
└── server/       # process startup/shutdown
public/
└── demo.html     # the entire frontend — Shopper and Merchant views
docs/
├── decision-contract.md   # the living architecture/design record for every stage of this project
└── data-model.md          # persisted schema reference
```

## Getting started

### Prerequisites

- Node.js 18+
- A running MongoDB instance
- A Groq API key (for negotiation/intent extraction)
- A Razorpay **Test Mode** account (for real Checkout orders + webhook)

### Install

```bash
npm install
```

### Configure environment

```bash
cp .env.example .env
```

| Variable | Required | Purpose |
| --- | --- | --- |
| `MONGODB_URI` | yes | MongoDB connection string |
| `RAZORPAY_WEBHOOK_SECRET` | yes | Verifies Razorpay webhook signatures |
| `PORT` | no (defaults to `3000`) | HTTP port |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | only for real Razorpay orders | Test Mode keys — never commit real values |
| `GROQ_API_KEY` | only for real negotiation/intent extraction | Powers the Buyer/Merchant/intent LLM calls |
| `GROQ_MODEL` | no | Overrides the default Groq model |
| `AGENT_AUTHORIZATION_SECRET` | only to sign/verify a real payment authorization | Any long random string |
| `DEMO_MERCHANT_ID` | only for the legacy single-merchant structured `/decisions`/`/negotiations` path | The seeded Merchant A's id |

Every one of these is read once, in `src/config/`, and exposed as a typed object — application code never reads `process.env` directly.

### Seed the demo catalogue

```bash
npm run seed
```

Idempotent — safe to re-run. Creates two merchants (one full demo catalogue, one that exists purely to prove tenant isolation), a demo customer, and prints the recommended natural-language demo prompts.

### Run

```bash
npm run dev
```

Then open `http://localhost:3000/demo.html`, or check `http://localhost:3000/health`.

### Test

```bash
npm test          # runs the full suite against real, disposable per-file MongoDB databases
npx tsc --noEmit   # type-check
npm run lint       # ESLint
```

## API surface

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | Liveness + DB connectivity |
| `POST /negotiations` | Natural-language or structured negotiation (dispatches by body shape) |
| `POST /offers/:offerId/accept` | Turns a validated Offer into an Order |
| `POST /customers/:customerRef/authorizations` | Issues a spending-constraint authorization |
| `GET /customers/:customerRef/authorizations/active` | Reads a customer's active authorization |
| `POST /orders/:orderId/agent-pay` | Agentic payment initiation (authorization-gated) |
| `POST /orders/:orderId/payment` | Human-initiated Checkout (independent of the agentic path) |
| `GET /orders/:orderId` | Order status lookup |
| `POST /merchants` | Register a store + its Agent Policy |
| `GET /merchants/:merchantId` | Merchant dashboard (store, policy, products) |
| `PATCH /merchants/:merchantId/policy` | Edit a store's Agent Policy |
| `POST /merchants/:merchantId/products` | Add a product |
| `GET /merchants/:merchantId/activity` | Live activity feed for a store |
| `POST /api/payments/webhook` | Razorpay webhook — the sole authority for `CONFIRMED` |

This is a demo — none of these endpoints require authentication. See `docs/decision-contract.md` for what a production deployment would need to add.

## Further reading

`docs/decision-contract.md` is the full, stage-by-stage design record for this project — every architectural decision, trust boundary, and trade-off made along the way, written as it was built rather than after the fact.
