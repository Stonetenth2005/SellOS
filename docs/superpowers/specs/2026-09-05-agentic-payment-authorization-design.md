# Agentic Payment Authorization Layer — Design Spec

Status: approved architecture from user direction ("Option B"), documented here
before writing-plans. Supersedes the paused Razorpay recurring-token design
(`spike-recurring-capability.ts` stays in the repo as a standalone capability
probe — it is not wired into this design and nothing here depends on it).

## 1. Goal

Add a deterministic **payment authorization layer** ("mandate" in spirit,
never in name outside this doc) between Order creation and payment execution,
and a **PaymentRail** abstraction so today's Razorpay Checkout is the first of
several possible execution rails. The negotiation, Offer, Order, and Razorpay
Checkout/webhook paths are extended, never rewritten.

Explicitly out of scope / not claimed:
- Razorpay Agentic Payments / UPI Reserve Pay (closed pilot, no account access — see prior capability report).
- AP2 protocol compliance (no SD-JWT, no W3C VC, no OpenID4VP). Terminology below is labeled **"AP2-inspired internal authorization layer"** only — never "AP2 integration."
- Cumulative multi-order budget tracking (each order is checked independently against the authorization's `maxAmount` ceiling; no running total is kept). This is a deliberate scope cut, not an oversight.

## 2. Architecture

```
Human authorization (demo button, no Razorpay involved)
        ↓  POST /customers/:customerId/authorizations
PaymentAuthorization (persisted, HMAC-signed)
        ↓
Existing negotiation → OFFER_CREATED → acceptOffer → Order  (UNCHANGED)
        ↓  POST /orders/:orderId/agent-pay  (NEW, separate from /payment)
verifyAuthorizationForOrder()  — deterministic gate, never touches an LLM
        ↓ (pass)
PaymentRail.createPayment(order, authorization)
        ↓
RazorpayCheckoutPaymentRail  →  reuses createRazorpayOrderForOrder() UNCHANGED
        ↓
Razorpay Checkout (agent-side demo still completes it today — see §7)
        ↓
Existing webhook → confirmOrderPaid()  (UNCHANGED, sole confirmation authority)
```

`POST /orders/:orderId/payment` (human path) is untouched and keeps working
exactly as today.

## 3. New model: `PaymentAuthorization`

`src/models/payment-authorization.model.ts`:

```
merchantId: ObjectId (ref Merchant)      -- issuing/demo merchant scope
customerId: ObjectId (ref Customer)      -- the buyer this authorization belongs to
authorizationId: string, unique          -- opaque public id (crypto.randomUUID())
agentId: string                          -- authorized agent identity (server constant, never client-supplied)
allowedMerchantIds: ObjectId[]            -- "allowed merchant(s)" constraint, min length 1
maxAmount: number                        -- budget ceiling, integer minor units
currency: string                         -- ISO 4217, e.g. "INR"
expiresAt: Date
status: 'ACTIVE' | 'REVOKED'
signature: string                        -- hex HMAC-SHA256 over the canonical constraint fields
```

Indexes: unique on `authorizationId`; `{merchantId, customerId, status}`.

No raw payment credentials of any kind — this record only ever describes a
*spending constraint*, never a card/token/account.

### Cryptographic binding

`signAuthorization(fields, secret)` / `verifyAuthorizationSignature(fields, signature, secret)`
in `src/services/payment-authorization-signing.service.ts`: HMAC-SHA256 over a
canonical JSON of `{authorizationId, customerId, agentId, allowedMerchantIds (sorted), maxAmount, currency, expiresAt}`,
compared with `crypto.timingSafeEqual` — the same pattern already used in
`razorpay-webhook.middleware.ts`. This gives a genuine, testable integrity
check ("tampered authorization" test: mutate a stored constraint field without
recomputing the signature → verification fails) without any new dependency or
asymmetric key machinery. This is the full extent of the "AP2-inspired
cryptographic binding" — explicitly not SD-JWT/VC, and documented as such
wherever this signature is discussed in code comments.

Secret: new optional env var `AGENT_AUTHORIZATION_SECRET`, read via
`env.agentAuthorizationSecret` in `env.config.ts` (optional, same
not-`requireEnv` pattern as `geminiApiKey`/`groqApiKey`/`razorpayKeyId` —
enforced lazily only at the point something actually signs/verifies, mirroring
`resolveDemoMerchantId`). Tests inject a fixed secret directly, never touching
real env. No `.env`/`.env.example` secret value is read or written by me —
I will tell the user the exact variable name to set.

## 4. `payment-authorization.errors.ts`

Mirrors `OfferAcceptanceError`/`RazorpayOrderCreationError` exactly:

```
AUTHORIZATION_NOT_FOUND      404
AUTHORIZATION_TAMPERED       409  -- signature mismatch
AUTHORIZATION_REVOKED        409
AUTHORIZATION_EXPIRED        409
MERCHANT_NOT_ALLOWED         403
CUSTOMER_MISMATCH            403  -- order not bound to this authorization's customer
AGENT_NOT_AUTHORIZED         403
AMOUNT_EXCEEDS_BUDGET        409
```

## 5. `payment-authorization.service.ts`

- `issueAuthorization({ merchantId, customerId, allowedMerchantIds, maxAmount, currency, expiresAt })`
  — the "human authorization" step. Validates inputs (`allowedMerchantIds`
  non-empty array of valid Merchant ids, `maxAmount` positive integer,
  `currency` matches `/^[A-Z]{3}$/`, `expiresAt` in the future), assigns the
  server constant `agentId`, computes and stores the signature, persists
  `ACTIVE`. The controller computes `expiresAt` from an allow-listed
  `expiresInMinutes` (default `60` if omitted, must be a positive integer) —
  the service itself only ever takes a concrete `expiresAt` Date, so the
  "default/derivation" logic lives once, at the HTTP boundary.

  `agentId` is a single exported constant, `AGENT_ID = 'sellos-negotiation-agent-v1'`,
  defined in `payment-authorization.service.ts` and re-exported for the
  controller/tests to reference — not configurable per request.
- `verifyAuthorizationForOrder({ merchantId, order })` — the deterministic
  gate, called only from `agent-payment.service.ts`:
  1. Look up the customer's most recent `ACTIVE` authorization (server-derived
     from `order.customerId` — the endpoint never accepts an authorization id
     from the client).
  2. Recompute the signature over the stored fields; timing-safe compare →
     `AUTHORIZATION_TAMPERED` on mismatch.
  3. `status === 'ACTIVE'` → else `AUTHORIZATION_REVOKED`.
  4. `expiresAt > now` → else `AUTHORIZATION_EXPIRED`.
  5. `order.merchantId` present in `allowedMerchantIds` → else `MERCHANT_NOT_ALLOWED`.
  6. `order.customerId` equals `authorization.customerId` → else `CUSTOMER_MISMATCH`.
  7. `authorization.agentId` equals the server `AGENT_ID` constant → else `AGENT_NOT_AUTHORIZED`.
  8. Load the Offer by `order.offerId`; assert `offer.finalAmount === order.amount`
     (defense-in-depth re-derivation of "Order → Offer → finalAmount", on top
     of the existing acceptance-time freeze) — any mismatch is a hard 500
     (data-integrity bug, not a client-facing rejection).
  9. `order.amount <= authorization.maxAmount` → else `AMOUNT_EXCEEDS_BUDGET`.

  Never reads any amount/economics from the request — every value checked
  comes from persisted Order/Offer/PaymentAuthorization documents.

## 6. Payment rail abstraction

`src/types/payment-rail.types.ts`:

```ts
export interface PaymentRailResult { razorpayOrderId: string; amount: number; currency: string; keyId?: string }
export interface PaymentRail {
  createPayment(order: OrderDocument, authorization: PaymentAuthorizationDocument): Promise<PaymentRailResult>;
}
```

`src/services/razorpay-checkout-payment-rail.service.ts`:

```ts
export class RazorpayCheckoutPaymentRail implements PaymentRail {
  constructor(private readonly provider: RazorpayOrderProvider) {}
  async createPayment(order, _authorization) {
    const result = await createRazorpayOrderForOrder({ orderId: order._id, merchantId: order.merchantId }, this.provider);
    return { razorpayOrderId: result.razorpayOrderId, amount: result.amount, currency: result.currency, keyId: env.razorpayKeyId };
  }
}
```

This is a thin wrapper reusing `createRazorpayOrderForOrder` **unchanged** —
zero duplication of the existing idempotent order-creation/race-guard logic.
Because idempotency already lives there (unique index on `razorpay.orderId`,
`alreadyCreated` short-circuit), **no new Order schema field is needed** for
double-charge protection — calling `/agent-pay` twice returns the same
Razorpay order both times. This is a deliberate simplification versus the
paused recurring-token design, which needed a lock field because it called a
real charge API directly; this rail only ever creates a Checkout-completable
Razorpay Order, same as the human path.

The seam for later: a future `RazorpayReservePayPaymentRail` implements the
same `PaymentRail` interface, uses `authorization`'s constraints to place a
real headless charge, and is swapped in at the one construction point in
`agent-payment.controller.ts` — nothing in negotiation/Offer/Order/webhook
changes.

## 7. `agent-payment.service.ts`

`initiateAgentPayment({ merchantId, orderId })`:
1. Load Order (merchant-scoped) — must exist and be payable (`orderStatus === 'CREATED'`), else `RazorpayOrderCreationError`-style rejection (reuse existing `ORDER_NOT_FOUND`/`ORDER_NOT_PAYABLE` semantics by importing the same error type — no new "not payable" reason invented).
2. `verifyAuthorizationForOrder({ merchantId, order })` — any failure propagates as `PaymentAuthorizationError`, and the Razorpay provider is never called.
3. On success: `rail.createPayment(order, authorization)` and return its result.

Never sets `orderStatus`/`paymentStatus` — the webhook remains sole authority,
identical to the human path.

## 8. Endpoints

- `POST /customers/:customerId/authorizations` — issues a `PaymentAuthorization` (allow-listed body: `merchantId`, `maxAmount`, `currency`, `expiresInMinutes` — server computes `expiresAt`). This is the demo's "Human authorization" button; it never talks to Razorpay.
- `GET /customers/:customerId/authorizations/active` — read-only status poll for the demo (mirrors the existing `GET /orders/:id` pattern), returns only non-sensitive fields (never `signature`).
- `POST /orders/:orderId/agent-pay` — the agentic path. No body is read for amount/economics. Response shape matches `POST /orders/:orderId/payment`'s (`razorpayOrderId, amount, currency, keyId`) plus `authorizationId` for demo transparency.
- `POST /orders/:orderId/payment` — **unchanged**.

New route files `payment-authorization.routes.ts`, `agent-payment.routes.ts`,
registered in `routes/index.ts` alongside the existing ones.

## 9. Demo page (`public/demo.html`)

- New section 0: **"HUMAN AUTHORIZATION — approve agent spending limit"** — customerId, merchantId (prefilled from the seeded demo merchant), maxAmount inputs; button posts to `/customers/:id/authorizations`; displays the returned `authorizationId`/`expiresAt`.
- Existing pay section splits into two clearly labeled, side-by-side buttons:
  - **"HUMAN CHECKOUT — Pay with Razorpay Checkout"** (existing `btnPay`, untouched).
  - **"AGENTIC PAYMENT — Authorized agent pays within user's limit"** (new `btnAgentPay`, posts to `/agent-pay`; on success opens the same Razorpay Checkout modal using the returned order — today's rail still needs a completed Checkout transaction, but the button's own label and the network call preceding it make it visually and functionally distinct: the server-side authorization gate has already run before any Razorpay order exists for this path).
- Same polling section (`GET /orders/:id`) confirms either path.

## 10. Tests

- `payment-authorization.service.test.ts`: issue + all 7 verification branches (valid, expired, revoked, wrong merchant, over budget, wrong customer binding, wrong agent, tampered signature).
- `agent-payment.service.test.ts`: fake `PaymentRail` — successful call invokes the rail exactly once with the persisted order/authorization; each authorization failure prevents any rail call; order-not-payable rejection; the function signature itself has no amount parameter (compile-time enforcement that nothing can override the persisted amount).
- `agent-payment.controller.test.ts`: HTTP-level — a client-supplied body `{ amount: 1 }` is ignored; response shape check.
- New `agent-payment-flow.integration.test.ts` (same pattern as `purchase-flow.integration.test.ts`, fake Razorpay provider): issue authorization → negotiate/accept fixture → agent-pay → webhook (`payment.captured`+`order.paid`) → `CONFIRMED`; a companion case proves the existing human-Checkout integration test file is untouched and still green.

## 11. Security invariants (restated as implementation checklist)

- No secret ever reaches `public/demo.html` beyond the existing `RAZORPAY_KEY_ID` convention.
- `/agent-pay` reads no amount/economics from the request body.
- Authorization verification is 100% deterministic code — no LLM call anywhere in `payment-authorization.service.ts` or `agent-payment.service.ts`.
- Signature comparison uses `crypto.timingSafeEqual` (mirrors existing webhook middleware).
- Authorization is bound to a specific customer and checked against the specific Order's `customerId`/`merchantId`/`amount`.
- Idempotency: relies on the existing `createRazorpayOrderForOrder` guarantee (documented in §6) — no new lock field.
- Webhook remains the sole `CONFIRMED` authority — `agent-payment.service.ts` never writes `orderStatus`/`paymentStatus`.

## 12. What is genuinely autonomous vs. not (to be restated in the final report)

- Genuinely agentic/LLM-driven today: the **negotiation** itself (existing Groq-based buyer/merchant agents) — it already refuses terms exceeding the buyer's stated budget (`BUDGET_EXCEEDED`).
- The **payment decision** (this deliverable) is deliberately **not** LLM-driven — `verifyAuthorizationForOrder` is pure deterministic code, per the explicit requirement to never trust LLM-provided amount/economics. "Agent-pay" names the fact that no human clicks Checkout at this step, not that an LLM approves the charge.
- Still dependent on today's Razorpay Checkout: completing the actual payment still requires the Checkout modal/test-card flow (no headless charge exists in this design) — this is the exact seam a future `RazorpayReservePayPaymentRail` would remove.

## 13. Files

New: `payment-authorization.model.ts`, `payment-authorization-signing.service.ts`,
`payment-authorization.errors.ts`, `payment-authorization.service.ts`,
`payment-rail.types.ts`, `razorpay-checkout-payment-rail.service.ts`,
`agent-payment.service.ts`, `payment-authorization.controller.ts`,
`agent-payment.controller.ts`, `payment-authorization.routes.ts`,
`agent-payment.routes.ts`, plus the test files in §10.

Modified: `env.config.ts` (+`agentAuthorizationSecret`), `models/index.ts`
(+export), `routes/index.ts` (+2 route registrations), `public/demo.html`
(+authorization section, +agentic-pay button).

Untouched: negotiation/candidate-matcher/decision-validator services, Offer
model/service, `order.service.ts`, `razorpay-order.service.ts`,
`razorpay-webhook.service.ts`, `payment.service.ts`, `razorpay-order.controller.ts`,
`payment.routes.ts` (webhook), `.env`.
