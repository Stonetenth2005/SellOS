# Mongoose Domain Models Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the 7 Mongoose schemas/models (`Merchant`, `Product`, `Customer`, `MerchantPolicy`, `Offer`, `Order`, `AuditEvent`) exactly as specified in `docs/data-model.md`, with no controllers/services/routes/business logic.

**Architecture:** Each entity gets its own `*.model.ts` file in `src/models/`, exporting a TS attrs interface, a Mongoose Document interface, and the compiled model. A small `src/models/shared/` folder holds the enum constant arrays and the embedded line-item sub-schema shared by `Offer` and `Order` (per §2.1/§3.6 — same shape, embedded not referenced). A barrel `src/models/index.ts` re-exports everything. A `node:test` file does schema-level `validateSync()` checks (no live DB required for structural validation).

**Tech Stack:** TypeScript (strict), Mongoose 8, `node:test` + `node:assert/strict` run via `tsx` (matches existing `dev` script tooling; no new dependency).

**Spec:** `docs/data-model.md` (authoritative — see full text already reviewed in-session)

## Global Constraints

- Do not implement controllers, routes, services, AI/agent logic, Razorpay integration, auth, or seed scripts.
- Do not implement business-workflow validation (e.g. offer amount invariant, policy-limit checks, offer immutability after acceptance) inside schemas — these are explicitly deferred to a future service layer per §7 of the spec.
- References only, never embedded full documents — except the two spec-sanctioned exceptions: line-item snapshots (`Offer.lineItems`, `Order.lineItems`) and small result sub-objects (`Offer.policyValidation`, `AuditEvent.policyResult`, `Customer.stats`).
- `Order.offerId` must carry a unique index at the DB level.
- Use `timestamps: true` everywhere except `AuditEvent` (createdAt only, no updatedAt — append-only, §3.7).
- Follow existing project file-naming convention: `*.model.ts` (parallel to `*.service.ts`, `*.controller.ts` already in the repo).

---

### Task 1: Shared enums and embedded line-item schema

**Files:**
- Create: `src/models/shared/enums.ts`
- Create: `src/models/shared/line-item.schema.ts`

**Interfaces:**
- Produces: `BUSINESS_OBJECTIVES`, `STRATEGIES`, `OFFER_STATUSES`, `ORDER_STATUSES`, `PAYMENT_STATUSES`, `AUDIT_EVENT_TYPES`, `ACTOR_TYPES` (each a `readonly string[]` `as const` array + derived union type, e.g. `Strategy`). `LineItemAttrs` interface and `lineItemSchema` (a `Schema<LineItemAttrs>` with `_id: false`, used as a subdocument array in both `Offer` and `Order`).

- [ ] **Step 1: Write `src/models/shared/enums.ts`**

```ts
export const BUSINESS_OBJECTIVES = ['MAXIMIZE_REVENUE', 'MAXIMIZE_MARGIN', 'CLEAR_INVENTORY', 'BALANCED'] as const;
export type BusinessObjective = (typeof BUSINESS_OBJECTIVES)[number];

export const STRATEGIES = ['DIRECT', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT', 'NONE'] as const;
export type Strategy = (typeof STRATEGIES)[number];

export const OFFER_STATUSES = ['DRAFT', 'VALIDATED', 'PRESENTED', 'ACCEPTED', 'REJECTED', 'EXPIRED'] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const ORDER_STATUSES = ['CREATED', 'CONFIRMED', 'FULFILLED', 'CANCELLED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = ['PENDING', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'REFUNDED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const AUDIT_EVENT_TYPES = [
  'INTENT_RECEIVED',
  'CATALOG_SEARCHED',
  'PRODUCT_SELECTED',
  'OFFER_CREATED',
  'POLICY_CHECKED',
  'OFFER_PRESENTED',
  'OFFER_ACCEPTED',
  'ORDER_CREATED',
  'PAYMENT_INITIATED',
  'PAYMENT_SUCCEEDED',
  'PAYMENT_FAILED',
  'RECOVERY_ACTION',
] as const;
export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

export const ACTOR_TYPES = ['MERCHANT_AGENT', 'CUSTOMER', 'SYSTEM', 'MERCHANT_USER'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];
```

- [ ] **Step 2: Write `src/models/shared/line-item.schema.ts`**

```ts
import { Schema, Types } from 'mongoose';

export interface LineItemAttrs {
  productId: Types.ObjectId;
  name: string;
  quantity: number;
  unitPrice: number;
  unitCost: number;
}

export const lineItemSchema = new Schema<LineItemAttrs>(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    quantity: { type: Number, required: true, min: 0 },
    unitPrice: { type: Number, required: true, min: 0 },
    unitCost: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);
```

- [ ] **Step 3: Verify it compiles**

Run: `npx tsc --noEmit`
Expected: no errors referencing these two files (other files don't exist yet, ignore those errors for now).

- [ ] **Step 4: Commit**

```bash
git add src/models/shared/enums.ts src/models/shared/line-item.schema.ts
git commit -m "feat(models): add shared enums and line-item subdocument schema"
```

---

### Task 2: Merchant model

**Files:**
- Create: `src/models/merchant.model.ts`

**Interfaces:**
- Consumes: `BUSINESS_OBJECTIVES`, `BusinessObjective` from `./shared/enums`
- Produces: `MerchantAttrs`, `MerchantDocument`, `Merchant` (Mongoose model)

- [ ] **Step 1: Write `src/models/merchant.model.ts`**

```ts
import { Schema, model, Document } from 'mongoose';
import { BUSINESS_OBJECTIVES, BusinessObjective } from './shared/enums';

export interface MerchantAttrs {
  merchantCode: string;
  name: string;
  description?: string;
  currency: string;
  businessObjective: BusinessObjective;
  isActive: boolean;
}

export interface MerchantDocument extends MerchantAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const merchantSchema = new Schema<MerchantDocument>(
  {
    merchantCode: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    description: { type: String },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    businessObjective: { type: String, required: true, enum: BUSINESS_OBJECTIVES },
    isActive: { type: Boolean, required: true },
  },
  { timestamps: true },
);

export const Merchant = model<MerchantDocument>('Merchant', merchantSchema);
```

- [ ] **Step 2: Verify with the validation test harness (added in Task 9)** — deferred; compile check for now.

Run: `npx tsc --noEmit`
Expected: no errors in this file.

- [ ] **Step 3: Commit**

```bash
git add src/models/merchant.model.ts
git commit -m "feat(models): add Merchant model"
```

---

### Task 3: Product model

**Files:**
- Create: `src/models/product.model.ts`

**Interfaces:**
- Produces: `ProductAttrs`, `ProductDocument`, `Product`

- [ ] **Step 1: Write `src/models/product.model.ts`**

```ts
import { Schema, model, Document, Types } from 'mongoose';

export interface ProductAttrs {
  merchantId: Types.ObjectId;
  sku?: string;
  name: string;
  description: string;
  category: string;
  attributes: Record<string, unknown>;
  price: number;
  cost: number;
  inventory: {
    quantity: number;
    trackInventory: boolean;
    lowStockThreshold?: number;
  };
  isActive: boolean;
  complementaryProducts: Types.ObjectId[];
  substituteProducts: Types.ObjectId[];
}

export interface ProductDocument extends ProductAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const productSchema = new Schema<ProductDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    sku: { type: String },
    name: { type: String, required: true },
    description: { type: String, required: true },
    category: { type: String, required: true },
    attributes: { type: Schema.Types.Mixed, default: {} },
    price: { type: Number, required: true, min: 0 },
    cost: { type: Number, required: true, min: 0 },
    inventory: {
      quantity: { type: Number, required: true, min: 0 },
      trackInventory: { type: Boolean, required: true },
      lowStockThreshold: { type: Number, min: 0 },
    },
    isActive: { type: Boolean, required: true },
    complementaryProducts: [{ type: Schema.Types.ObjectId, ref: 'Product', default: [] }],
    substituteProducts: [{ type: Schema.Types.ObjectId, ref: 'Product', default: [] }],
  },
  { timestamps: true },
);

productSchema.index({ merchantId: 1, isActive: 1 });
productSchema.index({ merchantId: 1, category: 1 });
productSchema.index({ merchantId: 1, sku: 1 }, { unique: true, sparse: true });
productSchema.index({ name: 'text', description: 'text' });

export const Product = model<ProductDocument>('Product', productSchema);
```

- [ ] **Step 2: Compile check**

Run: `npx tsc --noEmit`
Expected: no errors in this file.

- [ ] **Step 3: Commit**

```bash
git add src/models/product.model.ts
git commit -m "feat(models): add Product model"
```

---

### Task 4: Customer model

**Files:**
- Create: `src/models/customer.model.ts`

**Interfaces:**
- Produces: `CustomerAttrs`, `CustomerDocument`, `Customer`

- [ ] **Step 1: Write `src/models/customer.model.ts`**

```ts
import { Schema, model, Document, Types } from 'mongoose';

export interface CustomerAttrs {
  merchantId: Types.ObjectId;
  customerRef: string;
  displayName?: string;
  stats?: {
    totalOrders?: number;
    totalSpend?: number;
    firstOrderAt?: Date;
    lastOrderAt?: Date;
  };
}

export interface CustomerDocument extends CustomerAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const customerSchema = new Schema<CustomerDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    customerRef: { type: String, required: true },
    displayName: { type: String },
    stats: {
      _id: false,
      type: {
        totalOrders: { type: Number, min: 0 },
        totalSpend: { type: Number, min: 0 },
        firstOrderAt: { type: Date },
        lastOrderAt: { type: Date },
      },
      required: false,
    },
  },
  { timestamps: true },
);

customerSchema.index({ merchantId: 1, customerRef: 1 }, { unique: true });

export const Customer = model<CustomerDocument>('Customer', customerSchema);
```

- [ ] **Step 2: Compile check**

Run: `npx tsc --noEmit`
Expected: no errors in this file.

- [ ] **Step 3: Commit**

```bash
git add src/models/customer.model.ts
git commit -m "feat(models): add Customer model"
```

---

### Task 5: MerchantPolicy model

**Files:**
- Create: `src/models/merchant-policy.model.ts`

**Interfaces:**
- Consumes: `STRATEGIES`, `Strategy` from `./shared/enums`
- Produces: `MerchantPolicyAttrs`, `MerchantPolicyDocument`, `MerchantPolicy`

- [ ] **Step 1: Write `src/models/merchant-policy.model.ts`**

```ts
import { Schema, model, Document, Types } from 'mongoose';
import { STRATEGIES, Strategy } from './shared/enums';

export interface MerchantPolicyAttrs {
  merchantId: Types.ObjectId;
  maxDiscountPercentage: number;
  minMarginPercentage: number;
  maxBundleSize: number;
  maxOfferAmount: number;
  maxTransactionValue: number;
  allowedStrategies: Strategy[];
  requiresCustomerApproval: boolean;
  isActive: boolean;
}

export interface MerchantPolicyDocument extends MerchantPolicyAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const merchantPolicySchema = new Schema<MerchantPolicyDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    maxDiscountPercentage: { type: Number, required: true, min: 0, max: 100 },
    minMarginPercentage: { type: Number, required: true, min: 0, max: 100 },
    maxBundleSize: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isInteger, message: 'maxBundleSize must be an integer' },
    },
    maxOfferAmount: { type: Number, required: true, min: 0 },
    maxTransactionValue: { type: Number, required: true, min: 0 },
    allowedStrategies: [{ type: String, enum: STRATEGIES, required: true }],
    requiresCustomerApproval: { type: Boolean, required: true },
    isActive: { type: Boolean, required: true },
  },
  { timestamps: true },
);

merchantPolicySchema.index({ merchantId: 1, isActive: 1 }, { unique: true, partialFilterExpression: { isActive: true } });

export const MerchantPolicy = model<MerchantPolicyDocument>('MerchantPolicy', merchantPolicySchema);
```

- [ ] **Step 2: Compile check**

Run: `npx tsc --noEmit`
Expected: no errors in this file.

- [ ] **Step 3: Commit**

```bash
git add src/models/merchant-policy.model.ts
git commit -m "feat(models): add MerchantPolicy model"
```

---

### Task 6: Offer model

**Files:**
- Create: `src/models/offer.model.ts`

**Interfaces:**
- Consumes: `STRATEGIES`, `Strategy`, `OFFER_STATUSES`, `OfferStatus` from `./shared/enums`; `lineItemSchema`, `LineItemAttrs` from `./shared/line-item.schema`
- Produces: `OfferAttrs`, `OfferDocument`, `Offer`

- [ ] **Step 1: Write `src/models/offer.model.ts`**

```ts
import { Schema, model, Document, Types } from 'mongoose';
import { STRATEGIES, Strategy, OFFER_STATUSES, OfferStatus } from './shared/enums';
import { lineItemSchema, LineItemAttrs } from './shared/line-item.schema';

export interface OfferAttrs {
  merchantId: Types.ObjectId;
  customerId?: Types.ObjectId;
  policyId: Types.ObjectId;
  strategy: Strategy;
  lineItems: LineItemAttrs[];
  originalAmount: number;
  discountAmount: number;
  finalAmount: number;
  expectedMarginAmount: number;
  expectedMarginPercent: number;
  explanation: string;
  policyValidation?: {
    passed: boolean;
    violations: string[];
    checkedAt: Date;
  };
  status: OfferStatus;
  expiresAt?: Date;
}

export interface OfferDocument extends OfferAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const offerSchema = new Schema<OfferDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer' },
    policyId: { type: Schema.Types.ObjectId, ref: 'MerchantPolicy', required: true },
    strategy: { type: String, required: true, enum: STRATEGIES },
    lineItems: { type: [lineItemSchema], required: true },
    originalAmount: { type: Number, required: true, min: 0 },
    discountAmount: { type: Number, required: true, min: 0 },
    finalAmount: { type: Number, required: true, min: 0 },
    expectedMarginAmount: { type: Number, required: true },
    expectedMarginPercent: { type: Number, required: true },
    explanation: { type: String, required: true },
    policyValidation: {
      _id: false,
      type: {
        passed: { type: Boolean, required: true },
        violations: { type: [String], required: true, default: [] },
        checkedAt: { type: Date, required: true },
      },
      required: false,
    },
    status: { type: String, required: true, enum: OFFER_STATUSES, default: 'DRAFT' },
    expiresAt: { type: Date },
  },
  { timestamps: true },
);

offerSchema.index({ merchantId: 1, createdAt: -1 });
offerSchema.index({ merchantId: 1, status: 1 });
offerSchema.index({ customerId: 1, createdAt: -1 });

export const Offer = model<OfferDocument>('Offer', offerSchema);
```

Note: `expectedMarginAmount`/`expectedMarginPercent` deliberately have no `min: 0` — a negative value is a legitimate "this offer sells at a loss" signal that the future policy layer must be able to detect (see §2.2), not a structurally invalid state.

- [ ] **Step 2: Compile check**

Run: `npx tsc --noEmit`
Expected: no errors in this file.

- [ ] **Step 3: Commit**

```bash
git add src/models/offer.model.ts
git commit -m "feat(models): add Offer model"
```

---

### Task 7: Order model

**Files:**
- Create: `src/models/order.model.ts`

**Interfaces:**
- Consumes: `ORDER_STATUSES`, `OrderStatus`, `PAYMENT_STATUSES`, `PaymentStatus` from `./shared/enums`; `lineItemSchema`, `LineItemAttrs` from `./shared/line-item.schema`
- Produces: `OrderAttrs`, `OrderDocument`, `Order`

- [ ] **Step 1: Write `src/models/order.model.ts`**

```ts
import { Schema, model, Document, Types } from 'mongoose';
import { ORDER_STATUSES, OrderStatus, PAYMENT_STATUSES, PaymentStatus } from './shared/enums';
import { lineItemSchema, LineItemAttrs } from './shared/line-item.schema';

export interface OrderAttrs {
  merchantId: Types.ObjectId;
  customerId: Types.ObjectId;
  offerId: Types.ObjectId;
  lineItems: LineItemAttrs[];
  amount: number;
  currency: string;
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  razorpay?: {
    orderId?: string;
    paymentId?: string;
  };
}

export interface OrderDocument extends OrderAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const orderSchema = new Schema<OrderDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    offerId: { type: Schema.Types.ObjectId, ref: 'Offer', required: true, unique: true },
    lineItems: { type: [lineItemSchema], required: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    orderStatus: { type: String, required: true, enum: ORDER_STATUSES, default: 'CREATED' },
    paymentStatus: { type: String, required: true, enum: PAYMENT_STATUSES, default: 'PENDING' },
    razorpay: {
      _id: false,
      orderId: { type: String },
      paymentId: { type: String },
    },
  },
  { timestamps: true },
);

orderSchema.index({ merchantId: 1, createdAt: -1 });
orderSchema.index({ merchantId: 1, orderStatus: 1 });
orderSchema.index({ merchantId: 1, paymentStatus: 1 });
orderSchema.index({ customerId: 1, createdAt: -1 });
orderSchema.index({ 'razorpay.orderId': 1 }, { unique: true, sparse: true });
orderSchema.index({ 'razorpay.paymentId': 1 }, { unique: true, sparse: true });

export const Order = model<OrderDocument>('Order', orderSchema);
```

- [ ] **Step 2: Compile check**

Run: `npx tsc --noEmit`
Expected: no errors in this file.

- [ ] **Step 3: Commit**

```bash
git add src/models/order.model.ts
git commit -m "feat(models): add Order model"
```

---

### Task 8: AuditEvent model

**Files:**
- Create: `src/models/audit-event.model.ts`

**Interfaces:**
- Consumes: `AUDIT_EVENT_TYPES`, `AuditEventType`, `ACTOR_TYPES`, `ActorType` from `./shared/enums`
- Produces: `AuditEventAttrs`, `AuditEventDocument`, `AuditEvent`

- [ ] **Step 1: Write `src/models/audit-event.model.ts`**

```ts
import { Schema, model, Document, Types } from 'mongoose';
import { AUDIT_EVENT_TYPES, AuditEventType, ACTOR_TYPES, ActorType } from './shared/enums';

export interface AuditEventAttrs {
  merchantId: Types.ObjectId;
  orderId?: Types.ObjectId;
  offerId?: Types.ObjectId;
  customerId?: Types.ObjectId;
  eventType: AuditEventType;
  actor: {
    type: ActorType;
    id?: string;
  };
  summary: string;
  decision?: string;
  reason?: string;
  policyResult?: {
    passed?: boolean;
    violations?: string[];
  };
  metadata: Record<string, unknown>;
}

export interface AuditEventDocument extends AuditEventAttrs, Document {
  createdAt: Date;
}

const auditEventSchema = new Schema<AuditEventDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order' },
    offerId: { type: Schema.Types.ObjectId, ref: 'Offer' },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer' },
    eventType: { type: String, required: true, enum: AUDIT_EVENT_TYPES },
    actor: {
      _id: false,
      type: { type: String, required: true, enum: ACTOR_TYPES },
      id: { type: String },
    },
    summary: { type: String, required: true },
    decision: { type: String },
    reason: { type: String },
    policyResult: {
      _id: false,
      type: {
        passed: { type: Boolean },
        violations: { type: [String] },
      },
      required: false,
    },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

auditEventSchema.index({ orderId: 1, createdAt: 1 });
auditEventSchema.index({ offerId: 1, createdAt: 1 });
auditEventSchema.index({ merchantId: 1, eventType: 1, createdAt: -1 });

export const AuditEvent = model<AuditEventDocument>('AuditEvent', auditEventSchema);
```

- [ ] **Step 2: Compile check**

Run: `npx tsc --noEmit`
Expected: no errors in this file.

- [ ] **Step 3: Commit**

```bash
git add src/models/audit-event.model.ts
git commit -m "feat(models): add AuditEvent model"
```

---

### Task 9: Barrel export + model-validation test

**Files:**
- Create: `src/models/index.ts`
- Create: `src/models/models.test.ts`
- Modify: `package.json` (add `test` script)

**Interfaces:**
- Consumes: every model + attrs/document interface from Tasks 2–8
- Produces: single import surface `src/models/index.ts` for future services

- [ ] **Step 1: Write `src/models/index.ts`**

```ts
export * from './shared/enums';
export * from './shared/line-item.schema';
export * from './merchant.model';
export * from './product.model';
export * from './customer.model';
export * from './merchant-policy.model';
export * from './offer.model';
export * from './order.model';
export * from './audit-event.model';
```

- [ ] **Step 2: Write the failing test — `src/models/models.test.ts`**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import {
  Merchant,
  Product,
  Customer,
  MerchantPolicy,
  Offer,
  Order,
  AuditEvent,
} from './index';

const oid = () => new Types.ObjectId();

test('Merchant: rejects missing required fields and bad enum', () => {
  const doc = new Merchant({});
  const err = doc.validateSync();
  assert.ok(err);
  assert.ok(err?.errors.merchantCode);
  assert.ok(err?.errors.name);
  assert.ok(err?.errors.currency);
  assert.ok(err?.errors.businessObjective);
  assert.ok(err?.errors.isActive);

  const badEnum = new Merchant({
    merchantCode: 'acme',
    name: 'Acme',
    currency: 'INR',
    businessObjective: 'NOT_A_VALUE',
    isActive: true,
  });
  assert.ok(badEnum.validateSync()?.errors.businessObjective);
});

test('Merchant: accepts a valid document', () => {
  const doc = new Merchant({
    merchantCode: 'acme',
    name: 'Acme',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: true,
  });
  assert.strictEqual(doc.validateSync(), undefined);
});

test('Product: rejects negative price/cost/inventory and validates references', () => {
  const doc = new Product({
    merchantId: oid(),
    name: 'Widget',
    description: 'A widget',
    category: 'general',
    price: -1,
    cost: -1,
    inventory: { quantity: -5, trackInventory: true },
    isActive: true,
  });
  const err = doc.validateSync();
  assert.ok(err?.errors.price);
  assert.ok(err?.errors.cost);
  assert.ok(err?.errors['inventory.quantity']);
});

test('Product: accepts a valid document', () => {
  const doc = new Product({
    merchantId: oid(),
    name: 'Widget',
    description: 'A widget',
    category: 'general',
    price: 100,
    cost: 40,
    inventory: { quantity: 10, trackInventory: true },
    isActive: true,
  });
  assert.strictEqual(doc.validateSync(), undefined);
});

test('MerchantPolicy: rejects out-of-range percentages, non-integer bundle size, bad strategy enum', () => {
  const doc = new MerchantPolicy({
    merchantId: oid(),
    maxDiscountPercentage: 150,
    minMarginPercentage: -5,
    maxBundleSize: 2.5,
    maxOfferAmount: 1000,
    maxTransactionValue: 1000,
    allowedStrategies: ['NOT_A_STRATEGY'],
    requiresCustomerApproval: true,
    isActive: true,
  });
  const err = doc.validateSync();
  assert.ok(err?.errors.maxDiscountPercentage);
  assert.ok(err?.errors.minMarginPercentage);
  assert.ok(err?.errors.maxBundleSize);
  assert.ok(err?.errors['allowedStrategies.0']);
});

test('Offer: DRAFT offer without policyValidation is valid; bad status enum is rejected', () => {
  const valid = new Offer({
    merchantId: oid(),
    policyId: oid(),
    strategy: 'DISCOUNT',
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    originalAmount: 100,
    discountAmount: 10,
    finalAmount: 90,
    expectedMarginAmount: 50,
    expectedMarginPercent: 55.5,
    explanation: 'Discount applied',
  });
  assert.strictEqual(valid.validateSync(), undefined);
  assert.strictEqual(valid.status, 'DRAFT');

  const invalid = new Offer({ ...valid.toObject(), status: 'NOT_A_STATUS' });
  assert.ok(invalid.validateSync()?.errors.status);
});

test('Offer: allows negative expected margin (loss-making offer)', () => {
  const doc = new Offer({
    merchantId: oid(),
    policyId: oid(),
    strategy: 'DISCOUNT',
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    originalAmount: 100,
    discountAmount: 90,
    finalAmount: 10,
    expectedMarginAmount: -30,
    expectedMarginPercent: -300,
    explanation: 'Loss-leading offer',
  });
  assert.strictEqual(doc.validateSync(), undefined);
});

test('Order: defaults orderStatus/paymentStatus, rejects negative amount', () => {
  const doc = new Order({
    merchantId: oid(),
    customerId: oid(),
    offerId: oid(),
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    amount: -5,
    currency: 'INR',
  });
  assert.strictEqual(doc.orderStatus, 'CREATED');
  assert.strictEqual(doc.paymentStatus, 'PENDING');
  assert.ok(doc.validateSync()?.errors.amount);
});

test('AuditEvent: rejects bad eventType/actor.type, accepts minimal valid event', () => {
  const bad = new AuditEvent({
    merchantId: oid(),
    eventType: 'NOT_AN_EVENT',
    actor: { type: 'NOT_AN_ACTOR' },
    summary: 'x',
    metadata: {},
  });
  const err = bad.validateSync();
  assert.ok(err?.errors.eventType);
  assert.ok(err?.errors['actor.type']);

  const good = new AuditEvent({
    merchantId: oid(),
    eventType: 'INTENT_RECEIVED',
    actor: { type: 'CUSTOMER' },
    summary: 'Customer intent received',
    metadata: {},
  });
  assert.strictEqual(good.validateSync(), undefined);
});
```

- [ ] **Step 3: Add the test script to `package.json`**

```json
"test": "tsx --test src/models/models.test.ts"
```

- [ ] **Step 4: Run the test and confirm it fails before models are wired up correctly / passes after**

Run: `npm test`
Expected: all tests PASS (models already exist from Tasks 2–8 by the time this task runs; this step is the full-suite confirmation, not a red/green cycle for new production code).

- [ ] **Step 5: Run typecheck and lint**

Run: `npx tsc --noEmit && npx eslint src`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add src/models/index.ts src/models/models.test.ts package.json
git commit -m "test(models): add barrel export and schema-validation test suite"
```

---

## Self-review notes

- Every §3.x field table entry maps to a task above; §5 indexes are all present; §6 enums are all present as shared constants; §7 rules are explicitly NOT implemented in schemas (invariant checks, immutability, policy engine) per Global Constraints.
- No 8th "model" was created for the shared line-item schema or enums — they are plain `Schema`/constant exports, not registered Mongoose models, so the "exactly seven entities" constraint holds.
- Deviations from a literal reading of the doc (to flag in the final report, not to ask about): (1) `min: 0` added to monetary/quantity fields where the doc says "number" without an explicit range, per the task instructions' "non-negative ... where appropriate"; (2) no `min`/`max` on `Offer.expectedMarginAmount`/`expectedMarginPercent` since negative values are a valid loss-making signal; (3) `policyValidation` modeled as an optional subdocument (not required at the Offer level) to allow `DRAFT` offers where no policy check has run yet, reconciling §3.5's field table with §6.1's lifecycle notes; (4) light `match` format validation on ISO-4217 `currency` fields (3 uppercase letters) as a structural check, not a business rule.
