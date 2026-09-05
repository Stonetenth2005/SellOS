# SellOS — Domain / Data Model

Status: **Mongoose schemas implemented** for all entities below, including `Payment`. The Razorpay webhook event-processing layer (§9) is also implemented: `payment.authorized`/`payment.captured`/`payment.failed`/`order.paid` handling, webhook idempotency, and `order.paid`-only Order confirmation. Everything else — policy evaluation, offer generation, general controllers/routes/services — does not exist yet; this document remains the reference those future layers are built from.

## 1. Purpose

SellOS lets a merchant-side AI agent propose commercial decisions (discounts, bundles, substitutions, cross-sells) without being trusted to enforce its own limits. The data model exists to make three things true:

- Every commercial decision the agent proposes can be **validated deterministically** against merchant-defined limits, in code, outside the LLM.
- Every transaction's financial facts (price, cost, margin, amount) remain **historically correct** even after the underlying product data changes.
- Every step from buyer intent to payment can be **reconstructed after the fact** from an append-only audit trail.

The flow this model supports:

```text
Buyer Intent → Merchant Agent → Catalog + Inventory + Customer Context + Merchant Policies
    → Commercial Decision → Policy Validation → Offer → Customer Approval → Order
    → Razorpay Payment → Audit Trail
```

## 2. Design principles (answers to the required design questions)

These five decisions apply across every entity below and are referenced by name in the field tables.

### 2.1 Price/margin snapshotting

`Product.price` and `Product.cost` are **live, mutable** values — they represent "what this product costs/sells for right now." Anything that represents a **historical commercial decision** (`Offer`, `Order`) stores its own **snapshot** of `unitPrice`/`unitCost`/`name` per line item at the moment the offer was created or the order was placed. Nothing about a past `Offer` or `Order` is ever recomputed from the current `Product` document. This is the only way an order snapshotted at 499900 (₹4,999.00 — see §2.5 for the minor-unit representation) still reads 499900 after the product's price moves to 549900 (₹5,499.00).

### 2.2 Margin: derived vs. stored

- **`Product`: derived, not stored.** Margin is `price − cost` (and `marginPct = (price − cost) / price`). Storing it on `Product` would create a second value that can silently drift from `price`/`cost` if either changes and the margin field isn't recomputed in the same write. It's cheap to compute on read, so it isn't stored.
- **`Offer` / `Order`: stored, not derived.** `Offer.expectedMarginAmount`/`Offer.expectedMarginPercent` (see §3.5) and the per-line-item `unitCost` (Order) are frozen facts about a specific decision made against specific prices/costs at a specific time. These two `Offer` fields are **expected/projected values computed at offer-creation time** — not a guarantee of the margin actually realized once the order is fulfilled and paid. A policy check ("minimum margin ≥ 15%") was evaluated against that exact expected number — recomputing it later from a possibly-changed `Product` would silently invalidate the historical policy-validation result.

### 2.3 Inventory

A single stored `quantity` field is sufficient for this step — no reservation/hold/concurrency logic is being built yet. It is deliberately modeled as a **nested object** (`inventory: { quantity, trackInventory, lowStockThreshold }`) rather than a flat field, so that reservation-related fields (`reserved`, `available = quantity - reserved`) can be added later without changing the shape of existing fields or migrating a flat number into an object.

### 2.4 References vs. embedding

Default is **ObjectId references** everywhere, scoped by `merchantId`. The only embedded/denormalized data is:

- **Line-item snapshots** on `Offer`/`Order` — these are frozen facts about a transaction, not a shared mutable entity, so embedding is correct, not duplication.
- **Policy validation result** on `Offer`, and **policy result** on `AuditEvent` — a small, immutable snapshot of a check that happened, tied 1:1 to that document. It is not a queryable entity in its own right.
- **Customer aggregate stats** (`totalOrders`, `totalSpend`, `lastOrderAt`) — cheap rolling counters, not a duplicate of order data, kept for possible future agent decisioning. **Optional for the MVP** (see §3.3): unset/omitted for a customer with no computed statistics. The full order history is still reached via `Order.customerId`, never via an embedded array on `Customer`.

No entity embeds another entity's full document.

### 2.5 Monetary representation

Every field that represents a **monetary amount** — as opposed to a percentage or a plain count — is stored as an **integer number of the smallest unit of whatever currency applies to that document** (i.e. minor currency units: paise for INR, cents for USD, etc.), never as a floating-point major-unit value. For INR:

```text
₹1.00     → 100
₹4,999.00 → 499900
₹4,999.50 → 499950
```

This applies to: `Product.price`/`Product.cost`, `MerchantPolicy.maxOfferAmount`/`maxTransactionValue`, `Offer.originalAmount`/`discountAmount`/`finalAmount`/`expectedMarginAmount`, `Order.amount`, and the `unitPrice`/`unitCost` fields inside every `lineItems[]` snapshot. The currency that integer is denominated in is always the sibling `currency` field on the same document (or, where there is none — e.g. `Product` — the owning `Merchant.currency`); no monetary field carries its own currency code.

Floating-point major-unit storage was rejected because it reintroduces binary floating-point rounding error into figures a deterministic policy engine has to compare exactly (`amount <= maxTransactionValue`, margin thresholds, etc.) — the same reason most payment gateways, including Razorpay, represent amounts this way.

**Percentages and counts are unaffected.** `MerchantPolicy.maxDiscountPercentage`, `MerchantPolicy.minMarginPercentage`, and `Offer.expectedMarginPercent` are plain numeric percentages (`23.5` means 23.5%), not minor units. `MerchantPolicy.maxBundleSize`, `Product.inventory.quantity`, and `lineItems[].quantity` are plain integer counts, not monetary amounts, and are also unaffected.

`Offer.expectedMarginAmount` remains an integer under this rule even when negative — a negative value (e.g. `-50000`, i.e. a projected loss of ₹500.00) is a legitimate input to the future policy engine (see §2.2), not an invalid one; only its sign is unconstrained, not its being a whole minor-unit integer.

### 2.6 Razorpay payment architecture

This is the finalized shape of how Razorpay payment activity is recorded, independent of how webhooks are verified or processed (that logic is a future application-layer step — see §8).

- **A business `Order` can have many payment attempts.** Each attempt — successful or not — is its own `Payment` document referencing the same `Order.orderId`. This is a 1:N relationship, not 1:1:

  ```text
  Merchant
    └── Orders
          └── Payments (1:N)
  ```

- **Every valid Razorpay payment webhook we process can create or update a `Payment` record.** A webhook is the trigger, not the thing stored.
- **Failed payment attempts are retained**, not discarded or overwritten — a customer's card being declined and then succeeding on a second attempt produces two `Payment` documents, not one:

  ```text
  Business Order
    ├── Payment attempt 1 → FAILED
    ├── Payment attempt 2 → FAILED
    └── Payment attempt 3 → CAPTURED
             │
          order.paid
             │
             ▼
        Order → PAID
  ```

- **Successful/captured payment attempts are retained** in the same collection, alongside the failed ones — there is no separate "successful payments" collection.
- **We do not store webhook payloads or events in a separate webhook collection.** Webhook events are transport only — the mechanism that informs SellOS of payment activity — not a queryable entity in their own right. Only the resulting `Payment` record (and, for order confirmation, the `Order` document itself) is persisted.
- **`order.paid` is the only event that confirms the business `Order` as paid.** No individual `Payment` document reaching `CAPTURED` is, by itself, sufficient to mark `Order.paymentStatus` as settled — that transition happens only in response to `order.paid`. This matters because a business `Order` can in principle be satisfied by more than one payment attempt reaching a terminal state in ways that only the order-level event can adjudicate; the schema does not encode or enforce this transition (see §7).
- **Payment webhook arrival order does not determine business `Order` correctness.** Webhooks can arrive out of order (e.g. `payment.failed` for an earlier attempt arriving after `payment.captured` for a later one); the `Order`'s paid/not-paid state is derived from `order.paid` having arrived at all, not from the relative arrival order of `Payment`-level events.
- **Duplicate webhook delivery must be handled idempotently.** Razorpay may redeliver the same webhook more than once; the future webhook-processing layer is responsible for idempotent handling (e.g. keying off `razorpayPaymentId`). Nothing about the `Payment` schema itself performs this deduplication — see §7 and §8.
- **`razorpayPaymentId` is unique.** It identifies one individual payment attempt, so no two `Payment` documents may share it.
- **`razorpayOrderId` is NOT unique in the `Payment` collection.** Multiple payment attempts (e.g. a failed attempt followed by a successful retry) can belong to the same Razorpay order, so many `Payment` documents may legitimately share a `razorpayOrderId`.

## 3. Entities

### 3.1 Merchant

The tenant. Every other entity is scoped to a `merchantId`.

| Field                    | Type                                                                       | Purpose                                                                             |
| ------------------------ | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `_id`                    | ObjectId                                                                   | Primary key                                                                         |
| `merchantCode`           | string, unique                                                             | Human-readable, URL/API-safe identifier (slug) — used once external APIs/keys exist |
| `name`                   | string                                                                     | Display name                                                                        |
| `description`            | string (optional)                                                          | Free-text merchant description                                                      |
| `currency`               | string (ISO 4217)                                                          | Default currency for this merchant's products, offers, and orders                   |
| `businessObjective`      | enum: `MAXIMIZE_REVENUE \| MAXIMIZE_MARGIN \| CLEAR_INVENTORY \| BALANCED` | Directional signal for future agent decisioning; not enforced by policy itself      |
| `isActive`               | boolean                                                                    | Soft on/off switch for the whole merchant                                           |
| `createdAt`, `updatedAt` | Date                                                                       | Timestamps                                                                          |

### 3.2 Product

| Field                         | Type                                   | Purpose                                                                                                    |
| ----------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `_id`                         | ObjectId                               | Primary key                                                                                                |
| `merchantId`                  | ObjectId → Merchant                    | Tenant scope (required on every query)                                                                     |
| `sku`                         | string (optional, unique per merchant) | Merchant's own product code                                                                                |
| `name`                        | string                                 | Display name                                                                                               |
| `description`                 | string                                 | Free text                                                                                                  |
| `category`                    | string                                 | Simple string category for filtering (not a separate `Category` entity — no clear requirement for one yet) |
| `attributes`                  | object (key/value)                     | Free-form spec attributes (e.g. `color`, `size`) for filtering/search                                      |
| `price`                       | integer (minor currency units, see §2.5) | **Current** selling price — live value, see §2.1                                                           |
| `cost`                        | integer (minor currency units, see §2.5) | **Current** cost — live value, see §2.1                                                                    |
| `inventory.quantity`          | number                                 | Units currently available                                                                                  |
| `inventory.trackInventory`    | boolean                                | Whether stock is tracked for this product at all                                                           |
| `inventory.lowStockThreshold` | number (optional)                      | Enables future low-stock signals                                                                           |
| `isActive`                    | boolean                                | Whether the product is currently sellable                                                                  |
| `complementaryProducts`       | ObjectId[] → Product                   | Cross-sell candidates                                                                                      |
| `substituteProducts`          | ObjectId[] → Product                   | Substitution candidates                                                                                    |
| `createdAt`, `updatedAt`      | Date                                   | Timestamps                                                                                                 |

Notes:

- `currency` is **not** duplicated here — it's inherited from `Merchant.currency`. A product never needs its own currency unless multi-currency merchants become a requirement, which isn't in scope.
- `margin`/`marginPct` are **not** stored — see §2.2.
- `category` + `attributes` + a text index on `name`/`description` (see §5) are what "catalog search" runs against for now; nothing more elaborate is justified yet.

### 3.3 Customer

Deliberately minimal — no email, phone, or address is stored. SellOS only needs enough to make commercial decisions, not to be a CRM.

| Field                    | Type                        | Purpose                                                                                                                                               |
| ------------------------ | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_id`                    | ObjectId                    | Primary key                                                                                                                                           |
| `merchantId`             | ObjectId → Merchant         | Tenant scope                                                                                                                                          |
| `customerRef`            | string, unique per merchant | Opaque identifier supplied by the merchant's own system (their customer ID, a hashed contact handle, etc.) — SellOS never needs to know what it means |
| `displayName`            | string (optional)           | Minimal, non-sensitive label for UI/logs                                                                                                              |
| `stats.totalOrders`      | number (optional — MVP)     | Rolling aggregate, maintained on order completion. **Optional for the MVP** — see notes below                                                        |
| `stats.totalSpend`       | number (optional — MVP)     | Rolling aggregate. **Optional for the MVP** — see notes below                                                                                        |
| `stats.firstOrderAt`     | Date (optional — MVP)       | Rolling aggregate. **Optional for the MVP** — see notes below                                                                                        |
| `stats.lastOrderAt`      | Date (optional — MVP)       | Rolling aggregate — drives "repeat customer" / recency checks. **Optional for the MVP** — see notes below                                            |
| `createdAt`, `updatedAt` | Date                        | Timestamps                                                                                                                                            |

Notes:

- No `orders: ObjectId[]` array is stored on `Customer` — see §2.4. Order history is reached via `Order.find({ customerId })`; the `stats` object exists purely so "is this a repeat customer / how much have they spent" is an O(1) read instead of an aggregation query on every agent decision.
- **All four `stats.*` fields are optional for the initial MVP.** They are kept in the model because they may be useful for future agent decisions (repeat-customer detection, spend-based policy signals), but a `Customer` document may have some or all of them omitted/unset when no statistics have been computed for that customer yet — the field being absent simply means "no stats computed," not an error state.
- Maintaining/updating these aggregates (incrementing `stats.totalOrders`/`stats.totalSpend`, setting `stats.firstOrderAt`/`stats.lastOrderAt` on order completion) is application-level logic for a later step — see §8. This step does not build an aggregation/statistics subsystem: there is no background job, event listener, or write-path logic proposed here to keep these fields in sync.

### 3.4 MerchantPolicy

The deterministic guardrail. **This document is what the agent's proposals are checked against — it is never sent to or influenced by the LLM at decision time.**

| Field                      | Type                                                                       | Purpose                                                                               |
| -------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `_id`                      | ObjectId                                                                   | Primary key                                                                           |
| `merchantId`               | ObjectId → Merchant                                                        | Tenant scope                                                                          |
| `maxDiscountPercentage`    | number (0–100)                                                             | Ceiling on any single discount                                                        |
| `minMarginPercentage`      | number (0–100)                                                             | Floor on margin the agent must preserve                                               |
| `maxBundleSize`            | number (int)                                                               | Ceiling on product count in a `BUNDLE` offer                                          |
| `maxOfferAmount`           | integer (minor currency units, see §2.5)                                   | Ceiling on a single offer's final amount                                              |
| `maxTransactionValue`      | integer (minor currency units, see §2.5)                                   | Ceiling on a single order's total amount                                              |
| `allowedStrategies`        | enum[]: `DIRECT \| CROSS_SELL \| BUNDLE \| SUBSTITUTE \| DISCOUNT \| NONE` | Which commercial strategies the agent may use at all                                  |
| `requiresCustomerApproval` | boolean                                                                    | Whether an `Offer` must reach `ACCEPTED` before it can become an `Order`              |
| `isActive`                 | boolean                                                                    | Only one policy per merchant should be active at a time (see §5 partial unique index) |
| `createdAt`, `updatedAt`   | Date                                                                       | Timestamps                                                                            |

Notes:

- `maxOfferAmount` and `maxTransactionValue` are intentionally separate: `maxOfferAmount` bounds a single proposed offer, while `maxTransactionValue` bounds the order the offer converts into. In the common case they'll be equal, but keeping them distinct allows a future case — e.g. a bundle of multiple offers rolling into one order — without a schema change.
- Policy documents are **not edited in place** across merchant policy changes — a merchant updating their limits creates a new `MerchantPolicy` document with `isActive: true` and flips the previous one to `isActive: false`. This preserves history: an `Offer` references the exact policy version (`policyId`) it was checked against, so a later policy change never rewrites what an old offer's validation meant.

### 3.5 Offer

The agent's proposed transaction, before the customer has committed to anything.

| Field                           | Type                                                                       | Purpose                                                                                                                                   |
| ------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `_id`                           | ObjectId                                                                   | Primary key                                                                                                                               |
| `merchantId`                    | ObjectId → Merchant                                                        | Tenant scope                                                                                                                              |
| `customerId`                    | ObjectId → Customer (optional)                                             | Nullable — an offer can be drafted before a customer is identified                                                                        |
| `policyId`                      | ObjectId → MerchantPolicy                                                  | Exact policy version this offer was validated against                                                                                     |
| `strategy`                      | enum: `DIRECT \| CROSS_SELL \| BUNDLE \| SUBSTITUTE \| DISCOUNT \| NONE`   | The commercial approach chosen                                                                                                            |
| `lineItems[]`                   | array                                                                      | Snapshot per item: `{ productId, name, quantity, unitPrice, unitCost }` — see §2.1; `unitPrice`/`unitCost` are integer minor currency units, see §2.5 |
| `originalAmount`                | integer (minor currency units, see §2.5)                                  | Sum of line items at list price, snapshotted at creation                                                                                  |
| `discountAmount`                | integer (minor currency units, see §2.5)                                  | Snapshotted at creation                                                                                                                   |
| `finalAmount`                   | integer (minor currency units, see §2.5)                                  | Snapshotted at creation; invariant `finalAmount == originalAmount − discountAmount` enforced at write time (see §7), not re-derived later |
| `expectedMarginAmount`          | integer (minor currency units, see §2.5; may be negative)                 | `expectedRevenue − expectedProductCost`, snapshotted at creation — **expected/projected**, not a guaranteed realized margin (see §2.2, notes below) |
| `expectedMarginPercent`         | number (percentage — not minor units, see §2.5)                           | `(expectedMarginAmount / expectedRevenue) × 100`, snapshotted at creation — **expected/projected**, not a guaranteed realized margin (see §2.2, notes below) |
| `explanation`                   | string                                                                     | Concise, human-readable rationale — **not** chain-of-thought (see §3.8)                                                                   |
| `policyValidation.passed`       | boolean                                                                    | Result of the policy check                                                                                                                |
| `policyValidation.violations[]` | string[]                                                                   | Empty if passed; otherwise which constraint(s) failed                                                                                     |
| `policyValidation.checkedAt`    | Date                                                                       | When the check ran                                                                                                                        |
| `status`                        | enum: `DRAFT \| VALIDATED \| PRESENTED \| ACCEPTED \| REJECTED \| EXPIRED` | Lifecycle state, see §6                                                                                                                   |
| `expiresAt`                     | Date (optional)                                                            | Enables the `EXPIRED` transition                                                                                                          |
| `createdAt`, `updatedAt`        | Date                                                                       | Timestamps                                                                                                                                |

Notes:

- `expectedMarginAmount = expectedRevenue − expectedProductCost`, where **expected revenue** is `finalAmount` (what the customer would actually pay under this offer) and **expected product cost** is the sum of `lineItems[].unitCost × quantity`. `expectedMarginPercent = (expectedMarginAmount / expectedRevenue) × 100`. Both are computed once, at offer-creation time, from the prices/costs snapshotted into `lineItems[]` at that moment — they are **expected/projected** figures the policy check runs against, not a promise about the margin actually realized once the order is fulfilled and paid (actual realized margin, if ever needed, would be a separate future computation against `Order`, not a recomputation of these fields).
- Once `status` is `ACCEPTED`, every field except `status` itself becomes immutable from the application's perspective (an accepted offer's numbers are what became the order — they don't get edited after the fact). This is an application-layer rule for the service that will eventually write to this collection; Mongoose alone doesn't enforce it (see §7).

### 3.6 Order

The committed purchase. Designed to integrate cleanly with Razorpay without needing a schema change when that integration lands.

| Field                    | Type                                                            | Purpose                                                                                                                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_id`                    | ObjectId                                                        | Primary key                                                                                                                                                                                                                                           |
| `merchantId`             | ObjectId → Merchant                                             | Tenant scope                                                                                                                                                                                                                                          |
| `customerId`             | ObjectId → Customer                                             | Required — by the time an order exists, a customer has been identified                                                                                                                                                                                |
| `offerId`                | ObjectId → Offer, **unique index**                              | The accepted offer this order was created from — the unique index (see §5) guarantees at the database level that a single `Offer` can produce at most one `Order`, on top of service-level validation (see §7)                                       |
| `lineItems[]`            | array                                                           | Own snapshot, same shape as `Offer.lineItems` — copied at order-creation time so `Order` doesn't depend on `Offer` staying reachable/unchanged; `unitPrice`/`unitCost` are integer minor currency units, see §2.5                                     |
| `amount`                 | integer (minor currency units, see §2.5)                        | Final payable amount, snapshot of `offer.finalAmount` at conversion time                                                                                                                                                                              |
| `currency`               | string                                                          | Snapshot of `merchant.currency` at order time — a deliberate exception to "don't duplicate merchant currency" (see §3.2), because an order is a financial record that must stay correct even if the merchant's currency setting is ever changed later |
| `orderStatus`            | enum: `CREATED \| CONFIRMED \| FULFILLED \| CANCELLED`          | Fulfillment lifecycle — independent of payment                                                                                                                                                                                                        |
| `paymentStatus`          | enum: `PENDING \| AUTHORIZED \| CAPTURED \| FAILED \| REFUNDED` | Payment lifecycle — independent of fulfillment                                                                                                                                                                                                        |
| `razorpay.orderId`       | string (optional, unique sparse)                                | Razorpay order identifier, once integrated                                                                                                                                                                                                            |
| `razorpay.paymentId`     | string (optional, unique sparse)                                | Razorpay payment identifier, once integrated                                                                                                                                                                                                          |
| `createdAt`, `updatedAt` | Date                                                            | Timestamps                                                                                                                                                                                                                                            |

Notes:

- `orderStatus` and `paymentStatus` are two fields, not one, by explicit design — see §6.2 for why and how they interact. Fulfillment can proceed or stall independently of what's happening with the payment (e.g. a `CANCELLED` order can still have a `REFUNDED` payment recorded against it).
- `razorpay.*` fields are grouped under their own sub-object so the gateway's namespace is visually distinct from SellOS's own order/payment fields, and so adding more Razorpay-specific fields later doesn't touch the top level.

### 3.7 Payment

An individual Razorpay **payment attempt** against a business `Order` — not a webhook event and not a copy of a webhook payload. A single `Order` can have many `Payment` records: every failed attempt is retained alongside the eventual successful one, so the full attempt history for an order is reconstructable. See §2.6 for the full Razorpay payment architecture this entity implements.

| Field                    | Type                                       | Purpose                                                                                                          |
| ------------------------ | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `_id`                    | ObjectId                                   | Primary key                                                                                                       |
| `merchantId`             | ObjectId → Merchant                        | Tenant scope                                                                                                      |
| `orderId`                | ObjectId → Order                           | The business `Order` this payment attempt was made against — **not unique**; an `Order` can have many `Payment` documents (1:N, see §2.6) |
| `razorpayOrderId`        | string                                     | Razorpay's own order identifier for this attempt — **not unique**: multiple payment attempts (e.g. retries after a failure) share the same Razorpay order id |
| `razorpayPaymentId`      | string, **unique**                         | Razorpay's identifier for this specific payment attempt — unique because it identifies one individual attempt   |
| `amount`                 | integer (minor currency units, see §2.5)   | Amount for this attempt, in the smallest unit of `currency`                                                      |
| `currency`               | string (ISO 4217)                          | Currency this attempt's `amount` is denominated in                                                               |
| `status`                 | enum: `PENDING \| AUTHORIZED \| CAPTURED \| FAILED \| REFUNDED` | Outcome of this specific attempt (reuses the same vocabulary as `Order.paymentStatus`, see §2.6 note)             |
| `method`                 | enum: `CARD \| NETBANKING \| WALLET \| UPI \| EMI`              | Payment method used for this attempt                                                                              |
| `capturedAt`             | Date (optional)                            | When this attempt was captured; unset for attempts that never reach `CAPTURED` (e.g. `FAILED`)                    |
| `failure` (optional embedded object) | —                              | Selected Razorpay failure diagnostics for this attempt — unset for successful attempts                          |
| `failure.code`           | string (optional)                          | Razorpay error code (e.g. `BAD_REQUEST_ERROR`)                                                                    |
| `failure.description`    | string (optional)                          | Razorpay's human-readable error description                                                                       |
| `failure.source`         | string (optional)                          | Razorpay's attribution of where the failure originated (e.g. `customer`, `business`, `bank`)                      |
| `failure.step`           | string (optional)                          | Razorpay's attribution of which step of processing failed (e.g. `payment_authorization`)                          |
| `failure.reason`         | string (optional)                          | Razorpay's machine-readable failure reason (e.g. `card_expired`)                                                  |
| `createdAt`, `updatedAt` | Date                                       | Timestamps                                                                                                        |

```text
failure (optional embedded object)
├── code
├── description
├── source
├── step
└── reason
```

Notes:

- This entity represents **what happened to money**, not **what a webhook said**. Webhook payloads/events are not stored anywhere (see §2.6) — a valid webhook is the trigger that creates or updates the `Payment` record reflecting the attempt's current state.
- `amount`/`currency` follow the same integer-minor-units convention as every other monetary field (§2.5) — never floating-point major units.
- Nothing on this document decides whether the business `Order` is paid. That determination is made solely by the `order.paid` webhook event, as described in §2.6 — `Payment` is a record of attempts, not the authority on order-level payment confirmation.
- `failure` holds a small set of **selected diagnostic fields** (`code`, `description`, `source`, `step`, `reason`) copied out of a Razorpay failure webhook — never the complete webhook payload (see §2.6). All five fields are optional: successful payments carry no `failure` at all, and Razorpay does not guarantee every diagnostic field is present on every failure event. `Payment.status` remains the authoritative payment state; `failure` is explanatory detail only, embedded (`_id: false`) rather than a separate collection.

### 3.8 AuditEvent

The audit trail. Append-only from the application's perspective — no update or delete path is ever exposed for this collection, and there is deliberately no `updatedAt` field.

| Field                       | Type                                                          | Purpose                                                                                                                  |
| --------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `_id`                       | ObjectId                                                      | Primary key                                                                                                              |
| `merchantId`                | ObjectId → Merchant                                           | Tenant scope                                                                                                             |
| `orderId`                   | ObjectId → Order (optional)                                   | Nullable — early lifecycle events (e.g. `INTENT_RECEIVED`) happen before an order exists                                 |
| `offerId`                   | ObjectId → Offer (optional)                                   | Nullable, same reasoning                                                                                                 |
| `customerId`                | ObjectId → Customer (optional)                                | Nullable — may not be known yet at early events                                                                          |
| `eventType`                 | enum (see §6.3)                                               | What happened                                                                                                            |
| `actor.type`                | enum: `MERCHANT_AGENT \| CUSTOMER \| SYSTEM \| MERCHANT_USER` | Who/what triggered this event                                                                                            |
| `actor.id`                  | string (optional)                                             | Identifier of the actor, if applicable                                                                                   |
| `summary`                   | string                                                        | Concise, human-readable description of what happened                                                                     |
| `decision`                  | string (optional)                                             | The decision made, if this event represents one                                                                          |
| `reason`                    | string (optional)                                             | Concise justification — **not** chain-of-thought                                                                         |
| `policyResult.passed`       | boolean (optional)                                            | Mirrors `Offer.policyValidation` shape, for events where a policy check occurred                                         |
| `policyResult.violations[]` | string[] (optional)                                           | Same shape as above                                                                                                      |
| `metadata`                  | object                                                        | Small, structured key/value context (e.g. `{ searchQuery, resultsCount }`) — bounded structured data, not free-form logs |
| `createdAt`                 | Date                                                          | Event timestamp (no `updatedAt` — see above)                                                                             |

Notes on what NOT to store: no hidden chain-of-thought, no raw LLM prompt/response dumps. `summary`/`decision`/`reason` are short, human-auditable strings; `metadata` is for small structured facts, not logs.

### 3.9 PaymentAuthorization

A buyer-authorized **spending constraint** for the agentic payment path (see docs/decision-contract.md §21) — explicitly **not** a payment credential. No card number, token, mandate, or CVV of any kind is ever stored here.

| Field                | Type                                     | Purpose                                                                                          |
| -------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `_id`                 | ObjectId                                 | Primary key                                                                                       |
| `merchantId`          | ObjectId → Merchant                      | Tenant/issuing scope (server-derived, never client-supplied)                                      |
| `customerId`          | ObjectId → Customer                      | The buyer this authorization belongs to                                                           |
| `authorizationId`     | string, **unique**                       | Opaque public identifier (`auth_<uuid>`)                                                          |
| `agentId`             | string                                   | The authorized agent identity — always the server `AGENT_ID` constant, never client-supplied      |
| `allowedMerchantIds`  | ObjectId[] → Merchant, non-empty          | Which merchant(s) the agent may spend at under this authorization                                 |
| `maxAmount`           | integer (minor currency units, see §2.5) | Spending ceiling checked against each individual Order's amount — not a cumulative multi-order budget |
| `currency`            | string (ISO 4217)                        | Currency `maxAmount` is denominated in                                                            |
| `expiresAt`           | Date                                     | After this, the authorization can no longer be used                                                |
| `status`              | enum: `ACTIVE \| REVOKED`                | Current lifecycle state                                                                            |
| `signature`           | string (hex HMAC-SHA256)                 | Binds the fields above against tampering — see docs/decision-contract.md §21.3. Never exposed via any API response |
| `createdAt`, `updatedAt` | Date                                   | Timestamps                                                                                         |

Notes:

- Each Order is checked independently against `maxAmount` — there is no running/cumulative spend tracker across multiple Orders under the same authorization (a deliberate scope cut, see docs/decision-contract.md §21).
- `signature` is this system's entire "AP2-inspired cryptographic binding" — a symmetric HMAC verified with `crypto.timingSafeEqual`, not SD-JWT/W3C Verifiable Credentials/asymmetric signing. See docs/decision-contract.md §21.3 for why.

## 4. Relationships

```text
Merchant
  ├── Products            (Product.merchantId)
  ├── Customers           (Customer.merchantId)
  ├── MerchantPolicy       (MerchantPolicy.merchantId — multiple over time, one isActive)
  ├── Offers              (Offer.merchantId)
  ├── Orders              (Order.merchantId)
  ├── Payments            (Payment.merchantId)
  └── AuditEvents         (AuditEvent.merchantId)

Customer
  ├── Offers              (Offer.customerId, optional)
  └── Orders              (Order.customerId)

Offer
  ├── references MerchantPolicy (Offer.policyId)
  ├── references Product   (per line item)
  └── Order                (Order.offerId, unique index — one offer converts to at most one order, enforced at the database level; see §5, §7)

Order
  ├── references Offer     (Order.offerId)
  ├── references Product   (per line item, snapshotted)
  ├── Payments             (Payment.orderId — 1:N, see §2.6; one Order can have many payment attempts)
  └── AuditEvents          (AuditEvent.orderId)

Payment
  ├── references Merchant  (Payment.merchantId)
  └── references Order     (Payment.orderId)

Product
  ├── complementaryProducts → Product
  └── substituteProducts    → Product
```

All cross-entity relationships use MongoDB `ObjectId` references. There is no parent/child embedding of full documents anywhere in this model — only the point-in-time snapshots and small result objects described in §2.4.

## 5. Indexing strategy

| Collection     | Index                                                              | Reason                                                                                         |
| -------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Merchant       | `{ merchantCode: 1 }` unique                                       | Lookup merchant by its slug/code; enforce uniqueness                                           |
| Product        | `{ merchantId: 1, isActive: 1 }`                                   | Primary "list a merchant's active catalog" access pattern                                      |
| Product        | `{ merchantId: 1, category: 1 }`                                   | Category browse/filter within a merchant                                                       |
| Product        | `{ merchantId: 1, sku: 1 }` unique (sparse)                        | Prevent duplicate SKUs per merchant; fast SKU lookup                                           |
| Product        | text index on `{ name, description }`                              | Backs catalog search for this step; would be replaced by Atlas Search if search needs grow     |
| Customer       | `{ merchantId: 1, customerRef: 1 }` unique                         | Merchant-scoped customer lookup; prevents duplicate customer records for the same external ref |
| MerchantPolicy | `{ merchantId: 1, isActive: 1 }` partial-unique (`isActive: true`) | Fast fetch of the current policy; guarantees only one active policy per merchant at a time     |
| Offer          | `{ merchantId: 1, createdAt: -1 }`                                 | Recent offers per merchant (dashboards, agent context)                                         |
| Offer          | `{ merchantId: 1, status: 1 }`                                     | Operational queries — e.g. all `PRESENTED` offers awaiting a response                          |
| Offer          | `{ customerId: 1, createdAt: -1 }`                                 | A customer's offer history, for repeat-customer context                                        |
| Order          | `{ offerId: 1 }` unique                                            | Database-level guarantee that a single `Offer` can produce at most one `Order` — the final integrity safeguard behind service-level validation (see §7) |
| Order          | `{ merchantId: 1, createdAt: -1 }`                                 | Recent orders per merchant                                                                     |
| Order          | `{ merchantId: 1, orderStatus: 1 }`                                | Fulfillment-queue-style queries                                                                |
| Order          | `{ merchantId: 1, paymentStatus: 1 }`                              | Payment reconciliation queries                                                                 |
| Order          | `{ customerId: 1, createdAt: -1 }`                                 | Customer order history / repeat-purchase detection                                             |
| Order          | `{ 'razorpay.orderId': 1 }` unique sparse                          | Fast gateway-identifier lookup; prevents duplicate linkage on retries                          |
| Order          | `{ 'razorpay.paymentId': 1 }` unique sparse                        | Same, for payment identifier                                                                   |
| Payment        | `{ razorpayPaymentId: 1 }` unique                                  | Enforce that a Razorpay payment id identifies at most one payment attempt; fast lookup by it    |
| Payment        | `{ orderId: 1, createdAt: -1 }`                                    | List all payment attempts for a business Order, most recent first (see §2.6)                   |
| Payment        | `{ merchantId: 1, createdAt: -1 }`                                 | Recent payment attempts per merchant                                                            |
| Payment        | `{ merchantId: 1, status: 1 }`                                     | Payment reconciliation queries per merchant (mirrors `Order.paymentStatus` index above)          |
| Payment        | `{ razorpayOrderId: 1 }`                                           | Lookup all payment attempts sharing a Razorpay order id — deliberately not unique (see §2.6)    |
| AuditEvent     | `{ orderId: 1, createdAt: 1 }`                                     | Reconstruct one order's full timeline, in order                                                |
| AuditEvent     | `{ offerId: 1, createdAt: 1 }`                                     | Reconstruct one offer's full timeline, in order                                                |
| AuditEvent     | `{ merchantId: 1, eventType: 1, createdAt: -1 }`                   | Merchant-wide monitoring/analytics by event type                                               |

No index is proposed without a specific access pattern above driving it.

## 6. Lifecycle / status enums

### 6.1 Offer status

```text
DRAFT → VALIDATED → PRESENTED → ACCEPTED
                          ↓
                       REJECTED
                          ↓
                       EXPIRED
```

- `DRAFT` — agent has assembled line items and strategy, not yet policy-checked.
- `VALIDATED` — policy check has run (`policyValidation` populated); may have passed or failed.
- `PRESENTED` — shown to the customer (only reachable if `policyValidation.passed`).
- `ACCEPTED` — customer approved it; **terminal, immutable** (see §3.5, §7).
- `REJECTED` — customer declined, or it never passed validation and was closed out.
- `EXPIRED` — `expiresAt` passed before the customer responded.

### 6.2 Order status vs. payment status

Kept as two independent fields because fulfillment and payment can legitimately diverge:

```text
orderStatus:   CREATED → CONFIRMED → FULFILLED
                              ↓
                          CANCELLED

paymentStatus: PENDING → AUTHORIZED → CAPTURED
                              ↓            ↓
                           FAILED       REFUNDED
```

Example of why they're separate: an order can be `CANCELLED` after payment was already `CAPTURED`, which then needs a `REFUNDED` payment status — that's two facts changing on two different timelines, not one combined state. Which combinations are valid (e.g. `FULFILLED` should not coexist with `paymentStatus: FAILED`) is a business rule for the service layer to enforce later, not something the schema itself restricts (see §7).

### 6.3 AuditEvent event types

```text
INTENT_RECEIVED → CATALOG_SEARCHED → PRODUCT_SELECTED → OFFER_CREATED
    → POLICY_CHECKED → OFFER_PRESENTED → OFFER_ACCEPTED → ORDER_CREATED
    → PAYMENT_INITIATED → (PAYMENT_SUCCEEDED | PAYMENT_FAILED) → [RECOVERY_ACTION]
```

`RECOVERY_ACTION` is not strictly sequential — it can follow any failure point (e.g. `PAYMENT_FAILED`, or a rejected offer) and represents whatever the system/agent did in response.

### 6.4 MerchantPolicy strategies

```text
DIRECT | CROSS_SELL | BUNDLE | SUBSTITUTE | DISCOUNT | NONE
```

Used both as `MerchantPolicy.allowedStrategies` (what's permitted at all) and `Offer.strategy` (what was actually used) — the latter must be a member of the former, checked at validation time.

## 7. Data-integrity considerations

These are rules the future service layer must enforce; none of them are guaranteed by MongoDB/Mongoose on their own, and none are implemented in this step.

- **Multi-tenancy isolation**: Mongoose has no concept of row-level security. Every query against `Product`, `Customer`, `Offer`, `Order`, or `AuditEvent` must filter by `merchantId` in application code — there is no schema-level guarantee against cross-merchant data leakage.
- **Offer amount invariant**: `finalAmount == originalAmount − discountAmount` must be checked at write time when an `Offer` is created; it is a frozen fact afterward, not re-validated or re-derived on read.
- **Offer immutability after acceptance**: once `Offer.status` is `ACCEPTED`, no field except a further status transition may change. This must be enforced in the service layer (e.g. reject writes to financial fields when the existing document's status is already `ACCEPTED`).
- **One active policy per merchant**: enforced via the partial unique index in §5; the service layer must flip the old policy to `isActive: false` in the same operation that activates a new one.
- **Offer→Order uniqueness**: `Order.offerId` carries a unique index (see §5), so MongoDB itself refuses to persist a second `Order` referencing an `Offer` that already has one — a database-level guarantee, not just an application convention. Service-level validation (checking for an existing `Order` before creating a new one) is still expected to run first, both to fail fast with a clean error and to avoid relying on a duplicate-key exception as normal control flow; the unique index is the final, unbypassable safeguard behind it.
- **Policy enforcement is deterministic and external to the LLM**: `MerchantPolicy` fields are plain numeric/enum constraints, checked in code. The agent proposes a `strategy`/discount/amount; a policy-check step (not built yet) either sets `policyValidation.passed = true` or lists `violations` — the LLM never sees or decides the outcome of that check.
- **AuditEvent append-only**: no service method should ever update or delete an `AuditEvent` document. This is a convention enforced by only exposing a `create` operation in the future audit service, not a database-level constraint in this step.
- **Order currency snapshot**: `Order.currency` is copied from `Merchant.currency` at creation time specifically so a later merchant currency change can never reinterpret a historical order's amount.
- **Razorpay identifier idempotency**: unique sparse indexes on `razorpay.orderId`/`razorpay.paymentId` prevent the same gateway order/payment from being linked to more than one SellOS `Order`, which matters once retry logic is introduced during Razorpay integration.
- **Timeline reconstruction**: because every `AuditEvent` optionally carries `orderId`/`offerId` and always carries `createdAt`, the full history of a single order or offer can be reconstructed with a single indexed query (`{ orderId }` or `{ offerId }`, sorted by `createdAt`) without needing to touch `Offer`/`Order` documents themselves.
- **`Payment` records attempts, not order confirmation**: a `Payment` reaching `CAPTURED` does not by itself flip `Order.paymentStatus`. Only the future webhook-processing layer, acting on `order.paid`, may confirm the business `Order` as paid (see §2.6). The schema does not encode or enforce this transition.
- **Payment attempt uniqueness**: the unique index on `Payment.razorpayPaymentId` (see §5) is the database-level guarantee that one Razorpay payment attempt is never recorded twice; `Payment.razorpayOrderId` deliberately carries no such constraint, since one Razorpay order legitimately backs several attempts (see §2.6).
- **Webhook idempotency**: Razorpay may redeliver the same webhook more than once. Handling duplicate deliveries idempotently (e.g. keyed off `razorpayPaymentId`) is the responsibility of the future webhook-processing service layer, not the `Payment` schema — see §2.6, §8.

## 8. Explicitly out of scope for this step

- Reservation/concurrency handling for inventory (structure supports adding it; logic is not built).
- Any business logic: policy evaluation, offer generation, order state transitions beyond `order.paid` confirmation (see §9), aggregate maintenance on `Customer.stats`.
- Razorpay SDK integration (creating orders/payments) — only inbound webhook processing is implemented (see §9); how `Order.razorpay.orderId` gets set before a payment is attempted is a future step.
- Controllers, services, or routes for entities other than the webhook path in §9.
- AI/agent logic, authentication/authorization.

## 9. Razorpay webhook event-processing layer

Implements the "future webhook-processing layer" referenced throughout §2.6/§7. Signature verification (`src/middleware/razorpay-webhook.middleware.ts`) is unchanged and out of scope here; this section covers what happens after a signature is verified.

```text
Route (POST /api/payments/webhook)
  → verifyRazorpayWebhookSignature (HMAC-SHA256, unchanged)
  → payment.controller.handleRazorpayWebhook            (thin: ack / map error → status code)
  → razorpay-webhook.service.processRazorpayWebhookEvent (parses JSON, validates, dispatches)
  → payment.service / order.service                     (Payment upsert, Order confirmation)
  → MongoDB
```

- **Supported events**: `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`. Any other validly-signed event is acknowledged (200) without being processed — `processRazorpayWebhookEvent` returns `{ processed: false }` rather than throwing.
- **Validate before writing**: every handler fully parses and validates the payload it needs (payment entity fields, or the order entity for `order.paid`) before performing any database write, so a malformed payload never leaves a partial `Payment`/`Order` mutation.
- **`payment.authorized`/`payment.captured`/`payment.failed`** touch only the `Payment` collection (upsert keyed on the unique `razorpayPaymentId` — see §2.6/§7), never `Order`. `payment.captured` alone never confirms an `Order`.
- **`order.paid`** is the sole authority for Order confirmation (`order.service.confirmOrderPaid`), implementing this state model on `Order.orderStatus`:

  ```text
  CREATED             → atomically confirm (orderStatus: CONFIRMED, paymentStatus: CAPTURED)
  CONFIRMED/FULFILLED → idempotent no-op (already confirmed by an earlier delivery)
  CANCELLED           → processing error (409) — never silently revived
  not found           → processing error (404)
  ```

  The transition uses `findOneAndUpdate({ 'razorpay.orderId': id, orderStatus: 'CREATED' }, { $set: {...} })`: MongoDB applies updates to one document at a time, so of two concurrent `order.paid` deliveries for the same `Order`, only the first one's filter still matches — this is what makes the confirmation safe under concurrent duplicate webhooks without a multi-document transaction. Because `order.paid`'s payload includes the winning payment's own entity, the handler also upserts that `Payment` record as `CAPTURED` (unless the delivery was a no-op duplicate), so `Order` confirmation never depends on `payment.captured` having arrived first.
- **Payload verification**: request/response shapes for all four events were checked against Razorpay's published webhook payload documentation. One relevant finding: the payment entity carries no dedicated "captured at" field — only `created_at` (attempt creation time). `Payment.capturedAt` is therefore populated from the webhook envelope's own top-level `created_at` (when Razorpay fired the event), the closest available proxy, not from a nonexistent `entity.captured_at`.
- **No webhook/inbox collection**: per §2.6/§7, webhook payloads are never persisted — only the resulting `Payment`/`Order` documents.
- **Files**: `src/types/razorpay-webhook.types.ts`, `src/services/webhook.errors.ts`, `src/services/payment.service.ts`, `src/services/order.service.ts`, `src/services/razorpay-webhook.service.ts`, `src/controllers/payment.controller.ts`, `src/routes/payment.routes.ts`.
