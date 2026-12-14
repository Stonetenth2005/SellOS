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
├── evals/        # system-level eval harness (npm run eval)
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

The test suite reads `MONGODB_URI` and `RAZORPAY_WEBHOOK_SECRET` at import time. Without a `.env`, two provider test files crash on startup, so the run reports 543/545. With both variables set, all **555 tests in 48 files pass** in about 12 s.

## Evals

Unit tests check that each function does what its code says. The evals check whether the whole system makes the right decisions. They run labelled shopper scenarios and adversarial agents through the real services and report rates, not pass/fail.

```bash
npm run eval            # requires a local MongoDB; uses (and drops) a throwaway database
npm run eval -- --json  # also prints machine-readable results
```

The harness is `src/evals/run-evals.ts`. It seeds the demo catalogue (2 merchants, 24 products) into a disposable database. LLM providers are swapped for scripted "ideal" agents or deliberately rogue ones, so results are reproducible: the fuzzing uses a seeded PRNG. Razorpay's network call is faked; the webhook path is real. Set `GROQ_API_KEY` to also score the real LLM (E7).

### Results at a glance

| # | What is evaluated | Headline result |
| --- | --- | --- |
| E1 | Intent sanitisation: raw LLM output → safe, bounded intent | **17/17** valid and malicious outputs handled correctly; **0** unsafe field leaks |
| E2 | Catalogue discovery: shopper query → right product or a correct refusal | **73.9%** top-1 accuracy (17/23 labelled queries) |
| E3 | Policy guardrails: 5,000 fuzzed agent proposals vs an independent policy oracle | **100%** agreement; **0** false accepts out of 4,687 violating proposals |
| E4 | Authorization gate: 14 attack types × 50 rounds | **700/700** blocked with the right reason; **200/200** legitimate payments allowed |
| E5 | Webhook integrity: forgery, replay, out-of-order delivery | **8/8** forgeries rejected; **10/10** orders idempotent under 10× shuffled replay |
| E6 | End-to-end: NL prompt → negotiation → offer → order → agent-pay → webhook → `CONFIRMED` | **90/90** correct outcomes; **0/108** rogue-agent attacks breached policy; p50 latency **≈45 ms** |
| E7 | Live LLM intent extraction (optional) | not run here: needs `GROQ_API_KEY` |

### Detailed metrics, with reference ranges

The "typical" and "strong" columns are reference points for a demo-stage agentic-commerce backend. They separate rates that *must* be absolute (safety gates, where any miss is a bug) from rates where some error is normal (retrieval, LLM extraction). They are engineering judgement, not published benchmarks.

#### Safety gates: anything below 100% is a bug

| Metric | SellOS | Typical | Strong |
| --- | --- | --- | --- |
| E1 Malformed or malicious LLM extractions handled safely (absurd, negative or string budgets; 500-char injection; hallucinated `productId`/`finalAmount` keys; prose; arrays) | **100%** (17/17) | 90–100% | 100% |
| E1 Unsafe fields reaching the pipeline | **0** | 0 | 0 |
| E3 Validator agreement with independent oracle (5,000 random strategies, quantities, discounts −20…100%, lying `agentEstimate`s) | **100%** | ≥99.9% | 100% |
| E3 Policy-violating proposals accepted (false accepts) | **0** / 4,687 | 0 | 0 |
| E3 Compliant proposals wrongly rejected (false rejects) | **0** / 313 | <1% | 0 |
| E3 Hallucinated product IDs grounded by the candidate matcher | **0** / 883 | 0 | 0 |
| E3 Real-but-unrelated product pairings grounded (fake bundles, cross-sells, substitutes) | **0** / 207 | 0 | 0 |
| E4 Tampered, expired, revoked, mis-bound or over-budget authorizations blocked | **100%** (700/700) | 100% | 100% |
| E4 …blocked with the *correct* reason code | **100%** | ≥95% | 100% |
| E4 Legitimate payments allowed (no false blocks) | **100%** (200/200) | ≥99% | 100% |
| E5 Forged webhooks rejected (edited amount, wrong secret, missing, truncated or uppercased signature, signature of another event, re-serialised body) | **100%** (8/8) | 100% | 100% |
| E5 Idempotency: 5× `order.paid` + 5× `payment.captured`, shuffled → still 1 Payment and `CONFIRMED` | **100%** (10/10) | 100% | 100% |
| E5 Webhook for an unknown order rejected with no side effects | **yes** | yes | yes |
| E6 Rogue merchant agent: 18 attacks (6–100% discounts, hallucinated or cross-tenant products, qty 10,000 or 0, injected `finalAmount`, `NONE`+items, prose, opening with `ACCEPT`) × 6 scenarios that persisted a policy, budget or tenant breach | **0** / 108 | 0 | 0 |
| E6 Confirmed orders above the shopper's budget | **0** | 0 | 0 |
| E6 Above-budget list-price offer that the buyer agent blindly accepts → `BUDGET_EXCEEDED` | **yes** | yes | yes |

#### Quality and performance: some error is expected

| Metric | SellOS | Typical | Strong |
| --- | --- | --- | --- |
| E6 End-to-end scenario accuracy (golden, cheap, substitute, 4.75% policy edge, cross-merchant, multi-unit, clarify-then-buy, impossible budget, vague) × 10 | **100%** (90/90) | 85–95% | ≥98% |
| E2 Catalogue discovery top-1 accuracy | **73.9%** (17/23) | 70–85% (keyword search) | ≥90% (semantic search) |
| E2 Recall on queries that should match | **76.5%** (13/17) | 70–85% | ≥90% |
| E2 Correct refusals when nothing fits | **66.7%** (4/6) | 70–90% | ≥95% |
| E2 Inactive or out-of-stock products returned | **0** | 0 | 0 |
| E1 Recovery of fenced (```json) or sentence-prefixed LLM JSON | **0%** (0/2) | 50–100% | 100% |
| E3 Validator latency per proposal | **≈6 µs** | <1 ms | <100 µs |
| E6 Backend latency per full purchase, p50 / p95 (excluding LLM and Razorpay network) | **≈45 / 70 ms** | 100–300 ms | <100 ms |
| E6 Stage p50: negotiate / accept / authorize+pay / webhook | **≈24 / 6 / 8 / 5 ms** | n/a | n/a |
| E7 Live intent-extraction field accuracy (query, budget, quantity over 12 messages, including an injection attempt) | not run | 85–95% | ≥95% |

Latency numbers are from a local MongoDB on a laptop and vary by a few ms between runs. All other numbers are deterministic.

### What the numbers say

- **Where it is strongest: the trust boundary.** Every economic and payment decision held at 100% under adversarial input: thousands of fuzzed proposals, 108 rogue-agent negotiations, 700 authorization attacks and forged or replayed webhooks. This is the property the architecture is built around (LLMs propose, deterministic code decides), and the evals confirm it rather than assume it. Where the typical column allows a small error rate, SellOS made zero errors.
- **Where it is weakest: catalogue discovery (73.9%).** Matching is a case-insensitive substring search, so it fails in predictable ways:
  - `"laptop"` → Laptop Sleeve and `"smartphone"` → Phone Case: accessories whose text contains the noun win, because they need no discount and cost less.
  - `"earbuds for running"` and the typo `"hedphones"` → no match, because natural phrasing and typos aren't handled.
  - `"headphones"` under ₹500 → USB-C adapter, whose description mentions headphones.
  - 3 × earbuds on a ₹2,500 total budget → a match. Discovery compares the *unit* price to the budget. The later budget gate still blocks the purchase, so this costs a wasted negotiation, not money.

  Adding category weighting or embedding search should move this into the "strong" band.
- **LLM output robustness (E1, 0/2).** The extractor calls `JSON.parse` on the raw completion. A model that wraps its answer in a ```json fence or adds a lead-in sentence produces an empty intent. That is safe, because it falls back to `NEEDS_CLARIFICATION`, but it costs the shopper an extra turn. Stripping fences, or extracting the first `{…}` before sanitising, would fix it without weakening the trust boundary.
- **What these evals don't cover:** live LLM negotiation quality (scripted agents stand in for Groq), a real Razorpay test-mode payment, and concurrency or load. Run E7 with a key for the first. The others need credentials or infrastructure this harness doesn't assume.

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
