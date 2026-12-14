# SellOS: project explained for an interview

Last updated: Dec 15, 2026

## The pitch

SellOS is an agentic commerce backend: a shopper types what they want in plain language, AI agents negotiate a deal with the merchant, and the system pays through Razorpay, while deterministic code makes every decision that involves money. I built it for Razorpay's AI Growth & Agentic Commerce track.

**The 30-second version, as I would say it in an interview:**

> "A shopper says *'I want wireless headphones under 3,000 rupees'*. SellOS pulls the intent out of that sentence with an LLM, searches every merchant's catalogue, and runs a negotiation between a Buyer Agent and a Merchant Agent. It turns the result into a validated offer and an order, then checks a signed spending authorization the shopper gave earlier and creates a Razorpay payment. Only Razorpay's signed webhook can mark the order confirmed. The LLMs only propose; every price, discount, budget and payment check is plain TypeScript that re-verifies what the agents said."

**The problem it solves.** AI agents that shop for people are coming, but an LLM cannot be trusted with money. It can hallucinate a product, invent a 90% discount, or be talked into overspending by prompt injection. Merchants also need control: they want their own agent to negotiate, but only inside limits they set.

**Who uses it.**

- **Shoppers** describe what they want and approve a spending limit once. They never pick a merchant, a strategy or a discount.
- **Merchants** register a store, set an Agent Policy (maximum discount, minimum margin, allowed strategies, bundle size) and watch a live feed of negotiations against their store.

**What it deliberately is not.** It is "AP2-inspired", not AP2-compliant: the authorization is an HMAC-signed record, not a W3C Verifiable Credential. Payment still finishes in Razorpay Checkout with a human, because Razorpay's agentic payment products were closed pilots at the time. Saying this up front in an interview shows you know where the edges of your own system are.

## Architecture overview

SellOS is a layered Node.js and TypeScript backend: Express routes call thin controllers, which call services holding all the logic, which persist to MongoDB. The LLMs and Razorpay sit behind interfaces.

**Every money decision passes deterministic gates before Razorpay**

```mermaid
flowchart TB
    Client["Browser: public/demo.html<br/>Shopper and Merchant views, no build step"]
    API["Express API (TypeScript)<br/>routes, thin controllers, middleware: request log, webhook HMAC check, errors"]
    subgraph Services["Services: all business logic"]
        direction LR
        Intent["Intent + discovery<br/>LLM extracts intent<br/>sanitiser bounds it<br/>catalogue search"]
        Nego["Negotiation<br/>candidate menu<br/>buyer vs merchant<br/>grounded each turn"]
        Gates["Money gates<br/>policy validator<br/>budget check<br/>HMAC authorization"]
        Pay["Payments<br/>PaymentRail adapter<br/>signed webhook<br/>only it confirms"]
    end
    DB[("MongoDB (Mongoose)<br/>9 collections, merchantId on every record")]
    LLM["Groq / Gemini LLMs<br/>behind LlmProvider, output untrusted"]
    RZP["Razorpay<br/>Orders API, Checkout, webhooks"]
    Client --> API --> Services
    Services --> DB
    Services --> LLM
    Services <--> RZP
    style Gates fill:#dbeafe,stroke:#2563eb,stroke-width:2px
```

The highlighted box is the heart of the design: no request reaches Razorpay without passing the deterministic policy, budget and authorization checks.

**Tech stack.**

| Layer | Technology | Why |
| --- | --- | --- |
| Runtime | Node.js 18+, TypeScript (strict), Express 4 | Strong typing for money and status fields; simple HTTP layer |
| Database | MongoDB via Mongoose 8 | Flexible product attributes; unique and partial indexes for integrity |
| LLM | Groq (`openai/gpt-oss-120b`), Gemini as an alternative | Fast inference; swappable behind `LlmProvider` |
| Payments | Razorpay SDK: Orders API, Checkout, webhooks | The track's payment partner; India-first (INR, UPI) |
| Tests | `node:test` via `tsx`, real disposable MongoDB per file | No mocks of the database; fast TypeScript runs |
| Frontend | One static `public/demo.html` | Keeps focus on the backend |

**Folder layout.** `routes/` → `controllers/` (parse and shape HTTP only) → `services/` (business logic) → `models/` (Mongoose schemas). Supporting folders: `middleware/` (logging, webhook signature check, error handler), `types/` (shared contracts), `config/` (environment variables read once into a typed object), `seed/`, `evals/`.

**Interview line:** *"Controllers are thin and services are where decisions live, and the most important services are pure functions with no database or network calls, so they are trivially testable."*

## Core design principle: LLMs propose, deterministic code decides

Every LLM output in SellOS is treated as untrusted input, like a form submitted by a stranger, and is re-checked by pure TypeScript before it can affect money. This one rule explains most of the codebase.

**Where the LLM is allowed:**

- Understanding language: turning "3 pairs of earbuds under 2,500" into `{query, budget, quantity}`.
- Proposing negotiation terms: a strategy (discount, bundle, cross-sell, substitute) and the products involved.

**Where it is never allowed:** final price, discount amount, margin, the budget check, the authorization check, payment creation and order confirmation.

**Nothing untrusted reaches a money decision without a check**

```mermaid
flowchart LR
    subgraph U["Untrusted input"]
        U1["Shopper message"]
        U2["LLM agent proposal"]
        U3["Client request body"]
        U4["Razorpay webhook call"]
    end
    subgraph B["Boundary check"]
        B1["Sanitiser bounds every field"]
        B2["Allow-list parse + grounding"]
        B3["Re-read from DB, ignore body"]
        B4["HMAC check on raw body"]
    end
    subgraph T["Trusted decision"]
        T1["Validated intent"]
        T2["Price recomputed from DB"]
        T3["Amount from frozen Offer"]
        T4["Order CONFIRMED"]
    end
    U1 --> B1 --> T1
    U2 --> B2 --> T2
    U3 --> B3 --> T3
    U4 --> B4 --> T4
    style B fill:#dbeafe,stroke:#2563eb,stroke-width:2px
```

Each row is one kind of untrusted input. The highlighted middle column is the boundary: code there either rejects the input or rebuilds it from database state before any money decision uses it.

**How this shows up in the types.** The `AgentProposal` interface has no price or cost fields at all, so an agent cannot even *express* a price. The proposal is `{strategy, lineItems, proposedDiscountPercentage?, agentEstimate?, explanation}`, and the last three are marked advisory.

**How it shows up in the validator.** `validateCommercialDecision(input, proposal)` in `decision-validator.service.ts` is a pure function. It:

1. Checks structure: a `NONE` proposal must have no items, and any other strategy must have at least one.
2. Checks the strategy is in the merchant's `allowedStrategies`, and the bundle size is within `maxBundleSize`.
3. Resolves every line item against products the *backend* loaded. An unknown, inactive, zero-quantity or out-of-stock product is a violation, which stops hallucinated product IDs.
4. Recomputes the economics from the database's price and cost: original amount, discount amount, final amount, margin. The agent's own `agentEstimate` is never read.
5. Checks the result against `maxDiscountPercentage`, `minMarginPercentage`, `maxOfferAmount` and `maxTransactionValue`.
6. Returns every violation with its rule, observed value and limit, not just the first.

**Why it is a pure function.** The same input always gives the same answer, so it is cheap to unit-test, easy to fuzz (the eval runs 5,000 random proposals through it at about 6 µs each), and easy to explain to an auditor.

**Money is stored as integer minor units (paise).** Floats cannot represent 0.1 exactly, so ₹1,299.00 is stored as `129900`. Only percentages use floating point, and they are rounded to 6 decimal places to remove noise such as 2/3 × 100.

**Interview line:** *"I designed for the LLM being wrong or hostile. The model can suggest anything, but the agent's proposal type cannot carry a price, and the validator recomputes everything from the database. A prompt injection can at worst produce a proposal that gets rejected."*

## End-to-end walkthrough of one purchase

One purchase takes four HTTP calls from the client plus one webhook from Razorpay, and each step re-reads its inputs from the database instead of trusting the request. Example prompt: *"wireless headphones under 3000"*.

**Four client calls and one webhook complete a purchase**

```mermaid
sequenceDiagram
    participant S as Shopper
    participant A as SellOS API
    participant L as LLM (Groq)
    participant M as MongoDB
    participant R as Razorpay
    rect rgba(37, 99, 235, 0.06)
    Note over S,R: 1. Negotiate
    S->>A: POST /negotiations
    A->>L: extract intent
    L-->>A: intent fields
    A->>M: search catalogues
    A->>L: agent turns, up to 6
    L-->>A: proposals
    A->>M: validate, save Offer
    A-->>S: Offer returned
    end
    Note over S,R: 2. Accept
    S->>A: POST /offers/:id/accept
    A->>M: Order copied from Offer
    Note over S,R: 3. Pay
    S->>A: POST /orders/:id/agent-pay
    A->>M: verify authorization
    A->>R: create Razorpay order
    S->>R: shopper pays in Checkout
    Note over S,R: 4. Confirm
    R->>A: signed webhook: order.paid
    A->>M: Order CONFIRMED
```

The grey lines split the four phases: negotiate, accept, pay, confirm. Only the first phase calls the LLM; everything after it is deterministic.

**Call 1: `POST /negotiations` with `{customerRef, message}`.** The orchestrator is `runNaturalLanguageNegotiation`.

1. **Intent extraction (LLM).** `extractCustomerIntentFields` asks the model for JSON fields: query, budget, quantity, preferences.
2. **Intent validation (deterministic).** `mergeIntentFields` merges these with fields from earlier turns, and `resolveCustomerIntent` bounds-checks them. If something is missing it returns `NEEDS_CLARIFICATION` with a question, and the client sends the partial intent back next turn. The server stays stateless.
3. **Cross-merchant discovery (deterministic).** `findBestMatchingProductAcrossMerchants` searches every merchant with an active policy. The merchant is an *output* of this step, never a shopper input. No match returns `NO_MATCHING_PRODUCT`.
4. **Customer provisioning.** An upsert (`findOneAndUpdate` with `$setOnInsert`) creates the shopper's per-merchant Customer record if needed.
5. **Decision input.** `buildDecisionInput` loads the merchant's policy, the product, related products and customer stats into one `DecisionInput`.
6. **Negotiation (LLM, bounded).** `negotiateCommercialDecision` alternates Merchant Agent and Buyer Agent turns, up to 6 turns. Each turn must be JSON with an action of `PROPOSE`, `ACCEPT` or `WALK_AWAY`. Every proposal is *grounded*: checked against a list of pre-generated legal candidates.
7. **Policy validation, then budget gate.** On agreement, the validator recomputes the economics. If they break policy the result is `VALIDATION_FAILED`, and if the validator's own final amount is above the shopper's budget it is `BUDGET_EXCEEDED`.
8. **Offer.** `createOfferFromProposal` persists an Offer with a *frozen snapshot* of prices, costs and margin, with status `VALIDATED`.

Audit events are written along the way (`INTENT_RECEIVED`, `CATALOG_SEARCHED`, `PRODUCT_SELECTED`, `POLICY_CHECKED`, `OFFER_CREATED`), which power the merchant's live activity feed.

**Call 2: `POST /offers/:offerId/accept`.** `acceptOffer` atomically flips the Offer from `VALIDATED` to `ACCEPTED` and creates an Order copied from the Offer's snapshot, never from live product prices.

**Call 3: `POST /customers/:customerRef/authorizations`.** This is the one human step: the shopper approves a spending limit (maximum amount, currency, expiry, allowed merchants). The server signs it with HMAC-SHA256. It can happen before call 1.

**Call 4: `POST /orders/:orderId/agent-pay`.** `initiateAgentPayment` loads the Order (it must be `CREATED`) and runs `verifyAuthorizationForOrder`. If every check passes, `PaymentRail.createPayment` creates a Razorpay order. The request body carries no amount, so the client cannot change the price.

**Razorpay Checkout.** The shopper completes payment in the Checkout modal.

**Webhook: `POST /api/payments/webhook`.** Middleware verifies the `x-razorpay-signature` HMAC over the raw body. `order.paid` then moves the Order to `CONFIRMED` and records the Payment. This is the *only* code path that can confirm an order.

**Interview line:** *"Each step trusts only persisted state. The offer freezes the price, the order copies the offer, the payment reads the order, and only Razorpay's signed webhook can say the money arrived."*

## Data model and multi-tenancy

Nine MongoDB collections, modelled with Mongoose. Every business record carries a `merchantId`, and unique indexes enforce the integrity rules at the database level, not only in code.

| Collection | What it holds | Key rule |
| --- | --- | --- |
| Merchant | A store: name, `merchantCode`, currency, business objective | `merchantCode` is unique |
| MerchantPolicy | The limits on the merchant's agent: max discount, min margin, max bundle size, max offer and transaction value, allowed strategies | Partial unique index: only one *active* policy per merchant |
| Product | Name, category, price, cost, inventory, complementary and substitute product links | SKU unique per merchant; text index on name and description |
| Customer | A shopper *as seen by one merchant*, keyed by `customerRef` | `{merchantId, customerRef}` unique |
| Offer | A validated deal with a frozen snapshot of line items, prices, costs and margin | Status lifecycle `DRAFT → VALIDATED → ACCEPTED`, or `REJECTED` / `EXPIRED` |
| Order | The business order, copied from the Offer | `offerId` unique: one offer can make at most one order |
| Payment | One Razorpay payment *attempt* | `razorpayPaymentId` unique; `razorpayOrderId` deliberately not unique, because retries share it |
| PaymentAuthorization | The shopper's signed spending limit | `authorizationId` unique; status `ACTIVE` or `REVOKED` |
| AuditEvent | An append-only timeline of what happened and who did it | Indexed by order, offer, and merchant + type + time |

**An Offer freezes the price; only the webhook confirms an Order**

```mermaid
erDiagram
    MERCHANT ||--o{ CUSTOMER : "owns"
    MERCHANT ||--o{ PRODUCT : "sells"
    MERCHANT ||--|| MERCHANT_POLICY : "1 active"
    CUSTOMER ||--o{ OFFER : "receives"
    PRODUCT ||--o{ OFFER : "copied as snapshot"
    OFFER ||--o| ORDER : "1:1 (unique offerId)"
    ORDER ||--o{ PAYMENT : "attempts"
    PAYMENT_AUTHORIZATION ||--o{ ORDER : "gates payment"
    AUDIT_EVENT }o--o| ORDER : "references"
```

```mermaid
stateDiagram-v2
    direction LR
    state "Offer status" as OfferStatus {
        [*] --> VALIDATED : created by offer.service
        VALIDATED --> ACCEPTED : atomic accept
    }
    state "Order status" as OrderStatus {
        [*] --> CREATED : copied from Offer
        CREATED --> CONFIRMED : order.paid webhook only
    }
```

The schema also defines `DRAFT`, `PRESENTED`, `REJECTED` and `EXPIRED` for offers, and `FULFILLED` and `CANCELLED` for orders, but no code path sets them yet.

Offers are created directly as `VALIDATED`, and acceptance is the only transition in use. An Order leaves `CREATED` only through the `order.paid` webhook. The dashed states are a ready-made answer to "what would you add?".

**Concepts worth naming in an interview:**

- **Snapshotting.** An Offer stores the price and cost at the moment it was validated. If the merchant changes a price later, the order still charges what the shopper agreed to. Orders never read live product prices.
- **Order status vs payment status.** They are separate fields. An order can be `CREATED` while a payment is `FAILED` and then retried. Only `order.paid` moves the order to `CONFIRMED`.
- **References, not embedding.** Collections link by `ObjectId`, because offers, orders and payments have independent lifecycles and are queried separately. Line items *are* embedded in the Offer and Order, because they are frozen copies that belong to that one document.
- **Multi-tenancy by `merchantId`.** Every query is scoped by merchant. Looking up another merchant's offer returns the same `OFFER_NOT_FOUND` as an ID that does not exist, so the API does not even reveal that it exists. The seed creates a second merchant purely to test this isolation.
- **One shopper, many Customer records.** A shopper has one Customer document per merchant they buy from. The cross-merchant identity is the `customerRef` string, which is why the payment authorization is bound to `customerRef` rather than to a Customer `_id`.
- **Indexes follow access patterns.** Each index exists for a stated query, such as "orders for this merchant, newest first" (`{merchantId: 1, createdAt: -1}`). A *sparse* unique index (on `razorpay.orderId`) allows many documents with no value yet while preventing duplicates once set.
- **No multi-document transactions.** The local MongoDB runs standalone, and transactions need a replica set. Correctness comes instead from atomic single-document updates plus unique indexes, as the next sections explain.

## Agent negotiation and policy guardrails

Two LLM agents bargain in a bounded loop, but they can only pick from a menu of deals the backend generated in advance. Every deal they agree on then passes three separate gates: grounding, policy and budget.

**An agreed deal still has to pass policy and budget to become an Offer**

```mermaid
flowchart LR
    C["Candidate menu<br/>built from catalogue"] --> T["Agent turn (LLM)<br/>up to 6, 60 s each"]
    T --> Q{"action?"}
    Q -- WALK_AWAY --> NA(["NO_AGREEMENT"])
    Q -- PROPOSE --> G{"grounded?"}
    G -- "yes, other agent" --> T
    G -- no --> UG(["UNGROUNDED"])
    Q -- ACCEPT --> P["Policy validator"]
    P -- fail --> VF(["VALIDATION_FAILED"])
    P -- pass --> BG["Budget gate"]
    BG -- fail --> BE(["BUDGET_EXCEEDED"])
    BG -- pass --> O["Offer created<br/>price frozen, VALIDATED"]
    style O fill:#dbeafe,stroke:#2563eb,stroke-width:2px
```

A timeout, provider error or malformed reply also ends the loop, with no Offer.

Grounding runs on every proposal inside the loop; the policy and budget gates run once, after an `ACCEPT`. Every path except the highlighted one ends with no Offer.

**The two agents.**

- The **Merchant Agent** knows the merchant's policy, objective (maximise revenue, margin, clear inventory or balanced) and the candidates. It does *not* know the shopper's budget.
- The **Buyer Agent** knows the shopper's request and maximum budget and the candidates. It must never disclose or exceed the budget.

This is information asymmetry by design, like a real negotiation. Each agent gets its own context builder (`agent-context-builder`, `buyer-context-builder`), so neither can leak the other's private data.

**Step 1: Candidate generation (deterministic).** Before any LLM call, `generateCommercialCandidates` builds the list of legal deals from the catalogue:

| Strategy | Meaning |
| --- | --- |
| DIRECT | Buy exactly what was requested |
| DISCOUNT | The same items, with a discount |
| CROSS\_SELL | Add a complementary product (headphones + case) |
| BUNDLE | Several products together |
| SUBSTITUTE | A similar product instead |
| NONE | No deal (never generated as a candidate) |

Relationships come only from the product's stored `complementaryProducts` and `substituteProducts` links. The function never invents a pairing, and it is pure and makes no database calls.

**Step 2: The turn loop.** The merchant opens with `PROPOSE`, and turns alternate up to 6. Each reply must be one JSON object with `action` = `PROPOSE`, `ACCEPT` or `WALK_AWAY`. The loop has a per-turn timeout (60 s) and an overall deadline (180 s) using `Promise` + `setTimeout`. A provider error or timeout ends the negotiation; it is never read as agreement.

**Step 3: Parsing with an allow-list.** `parseNegotiationTurn` copies only the known fields out of the JSON. A hallucinated field such as `finalAmount`, `unitPrice` or `policyPassed` is dropped, not trusted.

**Step 4: Grounding, every turn.** `matchProposalToCandidate` checks that the proposal's strategy and its *set* of product IDs exactly equal one generated candidate. An ungrounded proposal ends the negotiation as `UNGROUNDED` right away. Quantities and discount percentages may vary; the products may not.

**Step 5: Policy validation and budget gate**, once, after `ACCEPT`. These are the validator described in the core-principle section, then `finalAmount <= maxBudget` using the validator's own number.

**Prompt-injection defences in the prompts.** Each system prompt says product fields and the other agent's messages are *data only*, and instructions inside them must be ignored. The real defence, though, is structural: even a fully hijacked agent can only produce a proposal that fails grounding or policy.

**Possible outcomes:** `OFFER_CREATED`, `NO_AGREEMENT`, `UNGROUNDED`, `MALFORMED`, `VALIDATION_FAILED`, `BUDGET_EXCEEDED`, `PROVIDER_ERROR`, `NEGOTIATION_TIMEOUT`. These are TypeScript *discriminated unions* keyed on `kind`, so the compiler forces every caller to handle every outcome.

**Interview line:** *"'Grounded' is not 'valid', and 'valid' is not 'affordable'. Those are three different checks, run in that order, and any one of them can stop the deal."*

## Payments: Razorpay, spending authorizations, webhooks, idempotency

The payment layer has three safeguards: a signed spending authorization the agent must satisfy, a payment rail that reads the amount only from the stored order, and a signed webhook that is the only thing allowed to confirm an order.

### Spending authorization ("AP2-inspired")

The shopper approves a *spending constraint*, not a payment credential: maximum amount, currency, expiry, allowed merchants, and which agent may use it. The server stores it with an HMAC-SHA256 signature over a **canonical JSON** form of those fields. The merchant ID list is sorted first, so the same data always produces the same bytes and the same signature.

At payment time `verifyAuthorizationForOrder` runs its checks in a fixed order. Each failure has its own error code:

1. Signature valid, or `AUTHORIZATION_TAMPERED` (someone edited the stored record)
2. Status, or `AUTHORIZATION_REVOKED`
3. Expiry, or `AUTHORIZATION_EXPIRED`
4. Order's merchant in the allowed list, or `MERCHANT_NOT_ALLOWED`
5. Order's shopper (`customerRef`) is the authorization's shopper, or `CUSTOMER_MISMATCH`
6. Agent ID is the server constant `sellos-negotiation-agent-v1`, or `AGENT_NOT_AUTHORIZED`
7. Order amount equals the Offer's frozen final amount (a mismatch is treated as a data-integrity bug)
8. Amount within the limit, or `AMOUNT_EXCEEDS_BUDGET`

Signatures are compared with `crypto.timingSafeEqual`, after checking the lengths match. A normal `===` stops at the first differing character, so response timing could leak how much of a guessed signature was right. This is a **timing attack**, and constant-time comparison prevents it.

**Why HMAC and not public-key signatures?** The same backend signs and verifies, so a shared secret is enough. If a third party such as a bank had to verify mandates, asymmetric signatures (or the real AP2 with verifiable credentials) would be needed.

### The PaymentRail abstraction

`PaymentRail` is an interface with one method, `createPayment(order, authorization)`. Today's implementation, `RazorpayCheckoutPaymentRail`, is a thin adapter around the same `createRazorpayOrderForOrder` function the human checkout path uses. When Razorpay's agentic or UPI Reserve Pay products open up, a new rail can be added without touching the authorization gate. This is the **Strategy pattern** with **dependency injection**: the rail is passed in, so tests pass a fake one.

Creating the Razorpay order is idempotent too: if the Order already has a `razorpay.orderId`, the existing one is returned instead of creating a second.

### Webhooks: the source of truth

The browser saying "payment succeeded" proves nothing, because a client can lie. Razorpay calls the server directly, and that call is what counts.

- **Signature over the raw body.** The route uses `express.raw()` so `req.body` holds the exact bytes Razorpay signed. If the body were parsed to JSON and re-serialised, spacing or key order could change and the HMAC would not match. The eval tests this: a re-serialised body is rejected.
- **Event handling.** `payment.authorized`, `payment.captured` and `payment.failed` only update the Payment collection. Only `order.paid` confirms the Order. Validly signed events of other types are acknowledged and ignored.
- **Idempotency.** Razorpay retries webhooks and can deliver them out of order. `confirmOrderPaid` uses `findOneAndUpdate({razorpay.orderId, orderStatus: 'CREATED'}, {$set: {orderStatus: 'CONFIRMED'}})`. Only the first delivery matches; later ones see `alreadyConfirmed` and do nothing. Payments are *upserted* by the unique `razorpayPaymentId`, so a replay updates the same row instead of adding one.

### The same pattern for offer acceptance

`acceptOffer` flips `VALIDATED → ACCEPTED` with one atomic `findOneAndUpdate` filtered on the old status. If ten requests arrive at once, MongoDB serialises the writes and only one matches. The losers either return the existing order or get `409 OFFER_ACCEPT_IN_PROGRESS`. As a final safety net, the unique index on `Order.offerId` rejects a duplicate insert with error `11000`, which the code turns into the same idempotent response.

**Interview line:** *"I get exactly-once effects from at-least-once delivery with a conditional atomic update plus a unique index. The status filter is a compare-and-swap; the index is the last line of defence."*

## LLM integration: providers, intent extraction, sanitisation

The LLM sits behind a two-field interface, every response is treated as untrusted text, and a deterministic sanitiser decides what survives. Swapping Groq for Gemini touches one file.

### The provider abstraction

```ts
interface LlmProvider {
  complete(req: { systemPrompt: string; userPrompt: string }): Promise<{ raw: string }>;
}
```

- **Adapter pattern.** `GroqLlmProvider` and `GeminiLlmProvider` each wrap one vendor SDK. They are the only files that import `groq-sdk` or `@google/genai`, and they return only `raw`, dropping usage stats and other vendor fields.
- **Interface segregation.** The Groq adapter depends on a tiny `GroqChatClient` interface (just `chat.completions.create`), not the whole SDK client. A real Groq client fits it structurally, and tests pass a plain fake object, with no network.
- **Dependency injection.** Services receive providers as arguments (`intentProvider`, `buyerProvider`, `merchantProvider`). The eval harness swaps in a `ScriptedProvider` that returns canned replies, which makes LLM-dependent tests reproducible.
- **Model choice.** The default is `openai/gpt-oss-120b` on Groq. The originally planned Llama 3.3 model was missing from the account's live model list, so I checked the real `/models` endpoint rather than trusting docs. Requests use `response_format: {type: 'json_object'}`, but JSON mode is treated as a convenience, never as a security boundary.

### Intent extraction

The extractor's system prompt limits the model to language understanding. It returns `{query, maxBudget, currency, preferences, quantity}`, with `null` for anything not stated, and is told never to invent a budget, product ID or price. The shopper's message is passed as `JSON.stringify(message)` with a note that it is data, not instructions, which makes simple prompt injection harder.

### Deterministic sanitisation

`sanitizeExtractedFields` then bounds-checks every field:

| Field | Rule |
| --- | --- |
| query | Trimmed, 1–200 characters |
| maxBudget | Converted to paise; must be > 0 and ≤ ₹10,00,000 (100,000,000 paise) |
| currency | Exactly 3 letters |
| quantity | Integer, 1–100 |
| preferences | At most 5, each ≤ 100 characters |
| anything else | Dropped (for example a hallucinated `productId` or `finalAmount`) |

A reply that is not valid JSON becomes an empty field set, which leads to `NEEDS_CLARIFICATION` rather than an error. Only a network failure or timeout (30 s) becomes `INTENT_PROVIDER_ERROR`.

### Multi-turn clarification without server state

If the shopper says "headphones" with no budget, the response is `NEEDS_CLARIFICATION` plus the `partial` intent so far. The client sends `previousIntent` back with the next message, and `mergeIntentFields` combines them. The server keeps no session, so it scales horizontally and survives restarts.

**Interview line:** *"Structured output from an LLM is a request, not a guarantee. I parse with an allow-list, bound every number, and make failure safe: bad JSON means 'ask again', never 'guess'."*

## Testing strategy and the eval harness

There are two layers: 555 tests in 48 files that check each function does what its code says, and an eval harness that scores whether the whole system makes the right decisions under realistic and hostile input.

### Unit and integration tests

- **Runner:** Node's built-in `node:test`, run through `tsx` so TypeScript needs no build step. All 555 pass in about 12 s.
- **Real database, not mocks.** Each test file gets its own throwaway MongoDB database (`sellos-test-<suffix>-<pid>`), created in `before()` and dropped in `after()`. This catches what mocks hide: unique-index violations, atomic update races, query filters that are subtly wrong.
- **Defensive cleanup.** Database drops on Windows sometimes did not persist at process exit. Instead of chasing the race, a `pretest`/`posttest` script deletes any leftover `sellos-test-*` database, and only those, so the real `sellos` database is never touched.
- **Fakes at the seams.** LLM providers and the Razorpay client are injected, so tests pass fakes with no network. The pure functions (validator, candidate generator, matcher, signing) are tested directly with no database at all.
- **Integration tests** such as `agent-payment-flow.integration.test.ts` run the full path across services.

### The eval harness (`npm run eval`)

Unit tests answer "does the code do what I wrote?". Evals answer "is what I wrote the right behaviour?". The harness seeds the demo catalogue (2 merchants, 24 products) into a disposable database and reports rates, not pass/fail.

| Suite | What it tests | Result |
| --- | --- | --- |
| E1 Intent sanitisation | 17 valid and malicious LLM outputs | 17/17 handled safely |
| E2 Catalogue discovery | 23 labelled shopper queries | 73.9% top-1 accuracy |
| E3 Policy fuzzing | 5,000 random proposals vs an independent oracle | 100% agreement, 0 false accepts |
| E4 Authorization gate | 14 attack types × 50 rounds | 700/700 blocked with the right reason |
| E5 Webhook integrity | Forgery, replay, out-of-order delivery | 8/8 forgeries rejected, 10/10 idempotent |
| E6 End to end | 9 scenarios × 10, plus 108 rogue-agent attacks | 90/90 correct, 0 breaches, p50 ≈ 45 ms |

Concepts behind it:

- **Fuzzing with an oracle.** E3 generates random proposals, including discounts from −20% to 100% and lying estimates, and compares the validator with a separately written reference implementation (the *oracle*). Disagreement would mean one of them is wrong.
- **Seeded PRNG.** The random generator is mulberry32 with a fixed seed, so every run produces the same 5,000 cases and any failure can be replayed.
- **Adversarial (red-team) agents.** E6 replaces the Merchant Agent with a scripted rogue one that tries 100% discounts, products from another merchant, quantity 10,000, injected `finalAmount` and more.
- **Safety vs quality metrics.** Safety gates must be 100%, because any miss is a bug. Quality metrics such as search accuracy allow some error. Reporting them separately avoids a misleading single "score".
- **Precision, recall and refusals.** E2 measures recall on queries that should match (76.5%) and correct refusals when nothing fits (66.7%), not just accuracy.
- **Latency percentiles.** p50 and p95, not averages, because averages hide slow outliers.

**Interview line:** *"The evals found real weaknesses: substring search picks a laptop sleeve for 'laptop', and fenced JSON from the LLM is dropped. I reported them rather than tuning the test set to hide them."*

## Concepts glossary

Every concept the project uses, with a one-line definition and where it appears in SellOS.

### AI and agents

| Concept | What it means | Where in SellOS |
| --- | --- | --- |
| Agentic commerce | AI agents that search, negotiate and pay on someone's behalf | The whole product |
| Multi-agent negotiation | Two LLM agents with different goals exchange offers | Buyer Agent vs Merchant Agent |
| Information asymmetry | Each agent sees only its own side's private data | Merchant never sees the budget |
| Grounding | Checking an LLM's output against known-true data | Proposals must match a generated candidate |
| Hallucination | An LLM stating something false with confidence | Invented product IDs, prices, discounts |
| Prompt injection | Text in the data that tries to override instructions | Shopper message and product fields marked "data only" |
| Structured output / JSON mode | Asking the model for machine-readable JSON | `response_format: json_object` |
| Allow-list parsing | Copying only known fields, dropping the rest | `parseNegotiationTurn`, `sanitizeExtractedFields` |
| Human in the loop | A person approves the risky step | Spending authorization; Razorpay Checkout |
| AP2 (Agent Payments Protocol) | A proposed standard for agents paying under signed mandates | The design SellOS's authorization borrows from |
| Evals | Scoring system behaviour on labelled and adversarial cases | `src/evals/run-evals.ts` |

### Backend and architecture

| Concept | What it means | Where in SellOS |
| --- | --- | --- |
| Layered architecture | Routes → controllers → services → models | `src/` folder layout |
| Thin controllers | HTTP handlers only parse and shape; logic lives in services | `controllers/` |
| Pure functions | Same input, same output, no side effects | Validator, candidate generator, matcher |
| Dependency injection | Passing collaborators in instead of creating them | LLM providers, `PaymentRail` |
| Adapter pattern | Wrapping a vendor API behind your own interface | `GroqLlmProvider`, `GeminiLlmProvider` |
| Strategy pattern | Swappable implementations of one interface | `PaymentRail` |
| Discriminated unions | A `kind` field the compiler uses to force exhaustive handling | Every pipeline outcome type |
| Typed config | Read env vars once into a typed object | `src/config/` |
| Stateless server | No session in memory; the client carries state | `previousIntent` for clarification |
| Timeouts | Bound every external call | `withTimeout` around LLM calls |
| Audit log / event trail | Append-only record of who did what | `AuditEvent`, merchant activity feed |

### Data and consistency

| Concept | What it means | Where in SellOS |
| --- | --- | --- |
| Multi-tenancy | Many merchants share one system, isolated by ID | `merchantId` on every query |
| Snapshotting | Copying values at decision time so later changes do not alter history | Offer freezes price and cost |
| Integer minor units | Store money as whole paise to avoid float errors | All amount fields |
| Atomic conditional update | Update only if a field still has the expected value (compare-and-swap) | `findOneAndUpdate` with a status filter |
| Unique and sparse indexes | Database-enforced uniqueness; sparse skips missing values | `Order.offerId`, `razorpay.orderId` |
| Partial unique index | Uniqueness only for documents matching a filter | One active policy per merchant |
| Upsert | Insert if missing, else update | Customer provisioning, Payment from webhook |
| Idempotency | Repeating a request has the same effect as doing it once | Offer acceptance, Razorpay order creation, webhooks |
| State machine | Records move through fixed statuses | Offer and Order lifecycles |

### Security and payments

| Concept | What it means | Where in SellOS |
| --- | --- | --- |
| HMAC-SHA256 | A keyed hash proving data came from someone with the secret and was not changed | Authorizations, webhooks |
| Canonicalisation | A fixed byte form of data before signing | Sorted JSON for authorizations; raw body for webhooks |
| Constant-time comparison | Comparing secrets without leaking timing | `crypto.timingSafeEqual` |
| Webhook as source of truth | Trust the provider's signed server call, not the browser | Only `order.paid` confirms |
| At-least-once delivery | Messages may arrive more than once or out of order | Razorpay webhook retries |
| Trust boundary | The line where data stops being trusted | LLM output, request bodies |
| Least privilege | Give each part only what it needs | Only the public Razorpay key ID reaches the browser |
| Non-enumeration | Not revealing whether another tenant's record exists | Same 404 for "other merchant" and "missing" |

### Testing

| Concept | What it means | Where in SellOS |
| --- | --- | --- |
| Integration testing on a real database | Tests hit a real disposable MongoDB | Per-file `sellos-test-*` databases |
| Fakes and test doubles | Simple stand-ins for external services | Scripted LLM providers, fake Razorpay client |
| Property-based fuzzing | Many random inputs checked against a rule | E3, 5,000 proposals |
| Test oracle | An independent implementation to compare against | E3 policy oracle |
| Seeded randomness | Reproducible random sequences | mulberry32 PRNG |
| Red-teaming | Deliberately attacking your own system | Rogue merchant agent, 108 attacks |
| Percentile latency | p50 and p95 rather than mean | E6 timing |

## Trade-offs, weaknesses and what comes next

The trust boundary is the strongest part; search quality, authentication and true autonomous payment are the gaps. Naming these yourself in an interview reads as maturity, not weakness.

### Deliberate trade-offs

| Decision | Why | Cost |
| --- | --- | --- |
| Deterministic validator over LLM judgement | Money decisions must be explainable and testable | Agents cannot be "creative" beyond the generated candidates |
| Exact-set grounding | Simplest rule that blocks invented products | An agent cannot propose 2 of a 3-item bundle |
| HMAC instead of verifiable credentials | One backend signs and verifies, so a shared secret is enough | Not interoperable with external AP2 parties |
| No database transactions | Standalone MongoDB has none; atomic updates + unique indexes are sufficient | Adding a second coupled write (such as inventory decrement) would need a replica set |
| Validator runs twice on the success path | Keeps `offer.service.ts` unchanged and self-defending | A few microseconds wasted |
| Substring catalogue search | Simple, predictable, no extra infrastructure | 73.9% top-1 accuracy |
| Single static HTML frontend | No build step, focus on the backend | Not production UI |

### Known weaknesses

- **Search quality.** "laptop" matches a Laptop Sleeve, and typos such as "hedphones" find nothing. Discovery compares *unit* price to the budget, so 3 units can match and then fail at the budget gate.
- **Fenced JSON.** A model reply wrapped in a \`\`\`json fence parses as empty and costs the shopper an extra turn.
- **No authentication.** Every endpoint is open, which is acceptable for a demo but the first thing production needs.
- **Payment is not fully autonomous.** A human still completes Razorpay Checkout.
- **`requiresCustomerApproval`** is stored in the policy but not enforced yet.
- **Not tested:** live LLM negotiation quality, a real Razorpay test-mode payment, and concurrency or load.

## Improvements roadmap

Build authentication first, because nothing ships without it, then take the five quick wins, which fix the weaknesses the evals found at low cost. The placements are my estimates, not measurements.

**Auth comes first; five quick wins lift search and robustness cheaply** (impact vs effort, estimated)

```mermaid
quadrantChart
    title Improvements by impact and effort
    x-axis Low effort --> High effort
    y-axis Low impact --> High impact
    quadrant-1 Big bets
    quadrant-2 Quick wins
    quadrant-3 Fill-ins
    quadrant-4 Later
    "1 Category search": [0.15, 0.85]
    "2 Total price vs budget": [0.12, 0.72]
    "3 Tolerant JSON": [0.2, 0.66]
    "4 Customer approval": [0.3, 0.6]
    "5 Live evals in CI": [0.38, 0.7]
    "6 Authentication": [0.58, 0.95]
    "7 Rate limits + monitoring": [0.62, 0.75]
    "8 Embedding search": [0.8, 0.85]
    "9 Inventory reservation": [0.88, 0.68]
    "10 Structured violations": [0.15, 0.3]
    "11 Load testing": [0.35, 0.4]
    "12 Queue webhooks": [0.7, 0.4]
    "13 Agentic rail + AP2": [0.9, 0.3]
```

Suggested order: 6, then 1–5, then 7, 8 and 9. Items 12 and 13 wait for real traffic or for Razorpay's agentic products to open.

| # | Improvement | What to build | How to measure success |
| --- | --- | --- | --- |
| 1 | Category-weighted search | Score matches on `name` and `category` above `description`, and penalise accessory categories when the query names a main product | E2 top-1 accuracy from 73.9% to 85%+; "laptop" no longer returns a sleeve |
| 2 | Total price in discovery | Compare `price × quantity` with the budget in `findBestMatchingProductAcrossMerchants` | Zero wasted negotiations ending in `BUDGET_EXCEEDED` for multi-unit requests |
| 3 | Tolerant JSON extraction | Strip \`\`\`json fences and take the first `{…}` before `JSON.parse`; the sanitiser still decides what is trusted | E1 fenced-JSON recovery from 0/2 to 2/2 |
| 4 | Enforce customer approval | When `requiresCustomerApproval` is true, stop at `PRESENTED` until the shopper confirms | A test proving no order is created without approval |
| 5 | Live evals in CI | Run E7 against the real model on every prompt or model change | Intent field accuracy tracked per commit; alert below 90% |
| 6 | Authentication and tenant checks | API keys or OAuth for merchants, signed sessions for shoppers, middleware checking the caller owns `merchantId` | Every endpoint returns 401 without credentials and 404 across tenants |
| 7 | Rate limits and LLM monitoring | Per-shopper and per-IP limits on LLM-backed routes; log tokens, cost and latency per call | Cost per purchase and p95 LLM latency on a dashboard |
| 8 | Embedding search | Store product embeddings, search by vector similarity with a typo-tolerant keyword fallback | E2 top-1 accuracy 90%+, correct refusals 95%+ |
| 9 | Inventory reservation | Decrement stock on offer acceptance inside a transaction (needs a MongoDB replica set), release on expiry | No oversold item under a concurrent-checkout test |
| 10 | Structured violations | Persist `PolicyViolation` objects, not strings, on the Offer | Merchants can query "offers rejected for margin" |
| 11 | Load testing | k6 or autocannon scripts for the full purchase path, with LLM calls faked | Throughput and p95 latency at 50 and 500 concurrent shoppers |
| 12 | Queue-based webhooks | Acknowledge the webhook fast, process from a queue with retries and a dead-letter queue | No webhook timeouts; failed events visible and replayable |
| 13 | Real agentic rail | A new `PaymentRail` for Razorpay Agentic Payments or UPI Reserve Pay; asymmetric mandates if third parties verify them | A purchase completes with no human in Checkout, still gated by the authorization |

**Interview line:** *"The evals tell me what to fix next. Search and JSON robustness are the measured weak spots, and each fix has a number it must move."*

## Likely interview questions with model answers

Short answers to the questions an interviewer is most likely to ask, each pointing back to the code.

**1. Why not let the LLM decide the price?**\
LLMs are non-deterministic, can hallucinate, and can be manipulated by prompt injection. Money needs the same answer every time and an audit trail. So the agent proposes a strategy and products, and `validateCommercialDecision` recomputes the price from the database. The proposal type has no price field at all.

**2. What stops a prompt-injected agent from giving a 100% discount?**\
Three layers. The parser drops unknown fields. Grounding rejects any product set not in the generated candidates. The validator rejects any discount above `maxDiscountPercentage` or any margin below `minMarginPercentage`. The eval tried 108 rogue-agent attacks; none got through.

**3. How do you handle Razorpay sending the same webhook twice?**\
The signature is verified first. Then `confirmOrderPaid` does a conditional atomic update that only matches an order still in `CREATED`. The first delivery confirms it; repeats find nothing to update and return `alreadyConfirmed`. Payments are upserted by the unique `razorpayPaymentId`.

**4. Why verify the webhook against the raw body?**\
The HMAC is computed over the exact bytes Razorpay sent. Parsing and re-serialising JSON can change spacing or key order, which changes the hash. `express.raw()` keeps the original bytes.

**5. Why `timingSafeEqual` instead of `===`?**\
`===` returns as soon as a character differs, so an attacker measuring response times could guess a signature byte by byte. `timingSafeEqual` always takes the same time.

**6. Two requests accept the same offer at the same moment. What happens?**\
Both try `findOneAndUpdate({_id, status: 'VALIDATED'}, {status: 'ACCEPTED'})`. MongoDB applies single-document updates atomically, so only one matches. The other returns the existing order, or a 409 if it is still being created. A unique index on `Order.offerId` is the final backstop.

**7. Why store money as integers?**\
Binary floating point cannot represent values like 0.1 exactly, so sums drift. Storing paise as integers makes all amount arithmetic exact. Only percentages use floats, rounded to 6 decimals.

**8. Why snapshot the price on the Offer?**\
So the shopper pays what they agreed to, even if the merchant edits the product afterwards. The Order copies the Offer, and payment reads the Order. Nothing downstream reads live prices.

**9. How is tenant isolation enforced?**\
Every query includes `merchantId`. Another merchant's record returns the same not-found error as a missing one, so its existence is not revealed. A second seeded merchant exists to test this, and the eval includes cross-tenant attacks.

**10. Why do you need evals if you have 555 unit tests?**\
Unit tests prove the code matches my intent. Evals test whether my intent is right, on realistic and hostile inputs. They found real issues, such as the search picking accessories, that no unit test would flag.

**11. How would you scale this?**\
The API is stateless, so it scales horizontally behind a load balancer. The LLM calls dominate latency, so I would add rate limits, caching of repeated intents, and async processing. Webhooks would go through a queue, and MongoDB would move to a replica set for availability and transactions.

**12. Why MongoDB and not Postgres?**\
Products have flexible attributes and documents map naturally to offers with embedded line items. The integrity rules I need (uniqueness, atomic status changes) are covered by unique and partial indexes and single-document atomic updates. If I needed multi-row transactions everywhere, Postgres would be a strong choice.

**13. Why a provider abstraction for the LLM?**\
To swap vendors without touching business logic, and to test with scripted fakes. It already paid off: the planned Groq model disappeared from the account's catalogue, and changing it touched one file.

**14. What would you change if you started again?**\
Put authentication in from day one, use embedding search for discovery, and make JSON extraction tolerant of code fences. I would keep the core rule, that LLMs propose and code decides, exactly as it is.

**15. Is this real agentic payment?**\
Partly. The agent reaches the payment step without a human clicking pay, gated by a signed spending limit. A human still completes Razorpay Checkout, because the fully headless rails were closed pilots. The `PaymentRail` interface is the seam where a real autonomous rail would plug in.

## Reusable prompt for any project

Paste the prompt below into Claude Code (or any coding agent with access to the repository), started from the project's root folder. Replace the two bracketed fields first. It produces a doc with the same structure as this one.

```markdown
You are preparing me for a technical interview about a project I built. The code is in this repository. Read it, then write a detailed explanation doc as if I were walking an interviewer through the project.

Context:
- My role on the project: [e.g. sole developer / backend lead]
- The role I'm interviewing for: [e.g. backend engineer, AI engineer, full-stack]

How to research:
1. Read the README, any docs/ or design files, package or dependency manifests, and the folder structure first.
2. Then read the code that matters most: the entry point, the main request flow end to end, the data models, and anything handling money, security, auth, concurrency or AI/LLM calls.
3. Read the tests and any eval or benchmark scripts, and note real numbers (test counts, accuracy, latency).
4. Base every claim on the code. Cite file and function names. If something is unclear or missing, say so; never invent features, numbers or results.

Write the doc with these sections, in this order:
1. The pitch: what it is, the problem, who uses it, plus a 30-second spoken version in quotes. Include what the project deliberately is not.
2. Architecture overview: a diagram of layers and components, the tech stack as a table (layer, technology, why), and the folder layout.
3. Core design principles: the one or two ideas that explain most of the code, with how they show up in types and functions. Add a diagram if there is a trust or ownership boundary.
4. End-to-end walkthrough: one real request or user journey, step by step, naming the functions involved. Add a sequence diagram.
5. Data model: every entity in a table (what it holds, key constraint), relationships, indexes, state machines (diagram them), and how consistency is ensured.
6. One section per major subsystem (for example auth, payments, search, AI, background jobs): how it works, why it is built that way, and the concepts involved. Diagram any loop, pipeline or branching flow.
7. Testing and quality: test strategy, tools, coverage of edge cases, evals or benchmarks with their numbers.
8. Concepts glossary: every concept the project uses, grouped (for example architecture, data, security, AI, testing), as tables of concept, plain definition, where it appears in this project.
9. Trade-offs and weaknesses: deliberate decisions as a table (decision, why, cost), and honest known weaknesses.
10. Improvements roadmap: an impact-vs-effort 2x2 diagram, then each improvement with what to build, how, and how to measure success.
11. Likely interview questions: 12 to 15 questions an interviewer would ask about this specific project, each with a short model answer that cites the code.

Style:
- Write in plain English, short sentences, first person where it is an answer I would say aloud.
- End each major section with one quotable "Interview line" I can memorise.
- Use tables for comparisons, diagrams for flows and structures, numbered lists for sequences.
- Explain every technical term the first time it appears, as if the interviewer might ask "what does that mean?".
- Be specific: real function names, real numbers, real limits from the code.
```

**Tips for using it.**

- Run it on a clean checkout, so the agent reads the code as it really is.
- For a large repository, add a line naming the 3 to 5 most important folders, so the agent spends its time there.
- Afterwards, read the interview questions aloud and rewrite any answer that does not sound like you.
