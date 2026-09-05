# Seed Demo Dataset Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Populate the empty `sellos` MongoDB database with a realistic, deterministic, idempotent demo dataset (1 Merchant, 1 MerchantPolicy, 9 Products, 4 Customers, 9 historical Offer+Order pairs) that supports four named demo scenarios, using only the existing Mongoose models — no new schema fields, no controllers/services/routes/agent logic.

**Architecture:** A new `src/seed/` directory holds two files: `seed-data.ts` (plain deterministic data constants — no I/O) and `seed.ts` (the runnable script — connects via the existing `src/config` helpers, upserts each collection in dependency order, resolves product-relationship and customer-stats references only after their targets exist, then disconnects). Idempotency is achieved via natural business keys already present in the schema: `merchantCode` (Merchant), `{merchantId, sku}` (Product), `{merchantId, customerRef}` (Customer), `{merchantId, isActive}` (MerchantPolicy). Historical Offer/Order pairs have no natural business key in the schema, so the script uses a deterministic non-production-looking string (e.g. `seed-order-ananya-01`) stored in `Order.razorpay.orderId` as the idempotency key: before creating an Offer+Order pair, the script checks whether an `Order` with that `razorpay.orderId` already exists and skips the pair if so.

**Tech Stack:** TypeScript, Mongoose 8, `tsx` (matches existing `dev`/`test` scripts), the project's existing `src/config` (`connectDatabase`/`disconnectDatabase`) and `src/utils/logger`.

**Spec:** `docs/data-model.md` (entity/field source of truth — not modified in this step) and the user's Step-2 seed-dataset request (dataset content, scenario requirements, idempotency requirement).

## Global Constraints

- Do not modify `docs/data-model.md` or any file in `src/models/`.
- Do not implement controllers, services, routes, agent/LLM logic, policy engine, offer-generation logic, Razorpay integration, frontend, auth.
- All monetary fields use integer minor currency units (paise for INR) — no floating-point major-unit values anywhere in the seed data.
- Only one `MerchantPolicy` document may have `isActive: true` for the merchant.
- Every `ObjectId` reference in seeded documents must point at a document created by this same seed run.
- Re-running the script must not create duplicate Merchants, Products, Customers, or historical Offer/Order pairs.
- Razorpay identifiers must be obviously-synthetic strings (`seed-order-...` / `seed-payment-...`), never realistic-looking production-style IDs.

---

## Dataset design (reference for all tasks)

**Merchant:** `merchantCode: 'acme-electronics'`, `name: 'Acme Electronics'`, `currency: 'INR'`, `businessObjective: 'MAXIMIZE_REVENUE'`, `isActive: true`.

**MerchantPolicy** (values fixed by the task): `maxDiscountPercentage: 5`, `minMarginPercentage: 20`, `maxBundleSize: 3`, `maxOfferAmount: 5000000`, `maxTransactionValue: 10000000`, `allowedStrategies: ['DIRECT','CROSS_SELL','BUNDLE','SUBSTITUTE','DISCOUNT']`, `requiresCustomerApproval: true` (an agent-proposed offer must be explicitly accepted by the customer before it becomes an order — matches the negotiation-style demo flow), `isActive: true`.

**Products** (9; all margins verified ≥ the 20% policy floor, including after a 5% discount — worst case is the laptop at 21.05% post-discount margin, still compliant):

| SKU | Name | Category | Price (paise) | Cost (paise) | Margin | Qty / Threshold | Notes |
|---|---|---|---|---|---|---|---|
| ACM-AUD-001 | Premium Wireless Headphones | Audio | 499900 | 349900 | 30.0% | 40 / 10 | substitute: ACM-AUD-002; complementary: case, adapter |
| ACM-AUD-002 | Mid-Range Wireless Headphones | Audio | 249900 | 174900 | 30.0% | 60 / 15 | substitute: ACM-AUD-001; complementary: case, adapter |
| ACM-ACC-003 | Headphone Carrying Case | Accessories | 79900 | 39900 | 50.1% | 120 / 25 | complementary to both headphones |
| ACM-ACC-004 | USB-C Audio Adapter | Accessories | 49900 | 19900 | 60.1% | 150 / 30 | complementary to both headphones |
| ACM-CMP-005 | UltraBook Pro 14" Laptop | Computing | 4799900 | 3599900 | 25.0% | 15 / 5 | complementary: stand, mouse |
| ACM-ACC-006 | Aluminum Laptop Stand | Accessories | 199900 | 99900 | 50.0% | 80 / 20 | complementary to laptop |
| ACM-ACC-007 | Wireless Mouse | Accessories | 129900 | 59900 | 53.9% | 100 / 25 | complementary to laptop |
| ACM-WER-008 | Smart Fitness Watch | Wearables | 1299900 | 899900 | 30.8% | **3 / 5 (LOW)** | substitute: ACM-WER-009 |
| ACM-WER-009 | Fitness Band Lite | Wearables | 399900 | 249900 | 37.5% | 90 / 20 | substitute: ACM-WER-008, healthy inventory |

**Customers** (4): `cust-priya-sharma` (Priya Sharma, new — no orders, no `stats`), `cust-rahul-verma` (Rahul Verma, returning — 3 historical orders), `cust-ananya-iyer` (Ananya Iyer, high-value — 4 historical orders, including the earliest one deliberately snapshotting a since-changed price of ₹5,499 for the headphones, now ₹4,999, to prove the line-item snapshot is independent of the live `Product` price), `cust-kavita-nair` (Kavita Nair, price-sensitive — 2 historical, lower-ticket, both discounted).

`Customer.stats` (`totalOrders`/`totalSpend`/`firstOrderAt`/`lastOrderAt`) are **not hand-computed** — the script derives them from the actual historical `Order` documents it creates for that customer (count, sum of `amount`, min/max `createdAt`), so they can never drift out of sync with the orders that justify them. Priya Sharma gets no `stats` update at all (matches §3.3's "absent = no stats computed").

**Historical Offer→Order pairs** (9 total, all `strategy` values within `allowedStrategies`, all `finalAmount` under both `maxOfferAmount` and `maxTransactionValue`, all `orderStatus: FULFILLED` / `paymentStatus: CAPTURED`, all `Offer.status: ACCEPTED` with a populated, passing `policyValidation`): 4 for Ananya, 3 for Rahul, 2 for Kavita, dated between 2026-02-05 and 2026-08-10 (all before the current date). Exact line items, discount percentages, and dates are in the data file below.

**Demo scenario support:**
- **Scenario 1 (discount avoidance):** a 15% discount on the flagship headphones (ACM-AUD-001) would both exceed the 5% policy ceiling *and* push margin to ~17.7% (below the 20% floor) — while a cross-sell of headphones + case + adapter yields more revenue at ~34.9% margin. The catalog numbers make the alternative strictly better; no logic is implemented.
- **Scenario 2 (cross-sell):** ACM-AUD-001/002 → ACM-ACC-003/ACM-ACC-004 (50–60% margin, 120–150 units in stock); ACM-CMP-005 → ACM-ACC-006/ACM-ACC-007 (50–54% margin, 80–100 units).
- **Scenario 3 (substitute):** ACM-AUD-001 (₹4,999) → ACM-AUD-002 (₹2,499, sufficient stock, 30% margin, plausible reason: shorter battery life / no ANC).
- **Scenario 4 (inventory-aware):** ACM-WER-008 has only 3 units against a threshold of 5 (low); its substitute ACM-WER-009 has 90 units (healthy).

---

### Task 1: Seed data constants

**Files:**
- Create: `src/seed/seed-data.ts`

**Interfaces:**
- Consumes: `BusinessObjective`, `Strategy`, `OrderStatus`, `PaymentStatus` types from `../models`
- Produces: `MERCHANT_SEED`, `MERCHANT_POLICY_SEED`, `ProductSeed` + `PRODUCT_SEEDS`, `CustomerSeed` + `CUSTOMER_SEEDS`, `HistoricalOrderLineItemSeed` + `HistoricalOrderSeed` + `HISTORICAL_ORDER_SEEDS` — all consumed by Task 2's `seed.ts`.

- [ ] **Step 1: Write `src/seed/seed-data.ts`** with the exact constants below (values match the Dataset design table above).

```ts
import type { BusinessObjective, Strategy, OrderStatus, PaymentStatus } from '../models';

export const MERCHANT_SEED = {
  merchantCode: 'acme-electronics',
  name: 'Acme Electronics',
  description:
    'Consumer electronics retailer specializing in premium and mid-range audio, computing, and wearable products.',
  currency: 'INR',
  businessObjective: 'MAXIMIZE_REVENUE' as BusinessObjective,
  isActive: true,
};

export const MERCHANT_POLICY_SEED = {
  maxDiscountPercentage: 5,
  minMarginPercentage: 20,
  maxBundleSize: 3,
  maxOfferAmount: 5000000,
  maxTransactionValue: 10000000,
  allowedStrategies: ['DIRECT', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT'] as Strategy[],
  requiresCustomerApproval: true,
  isActive: true,
};

export interface ProductSeed {
  sku: string;
  name: string;
  description: string;
  category: string;
  attributes: Record<string, unknown>;
  price: number;
  cost: number;
  inventory: { quantity: number; trackInventory: boolean; lowStockThreshold: number };
  isActive: boolean;
  complementarySkus: string[];
  substituteSkus: string[];
}

export const PRODUCT_SEEDS: ProductSeed[] = [
  {
    sku: 'ACM-AUD-001',
    name: 'Premium Wireless Headphones',
    description:
      'Over-ear wireless headphones with active noise cancellation and 30-hour battery life, aimed at premium audio buyers.',
    category: 'Audio',
    attributes: { color: 'Matte Black', connectivity: 'Bluetooth 5.3', batteryLifeHours: 30, noiseCancellation: true },
    price: 499900,
    cost: 349900,
    inventory: { quantity: 40, trackInventory: true, lowStockThreshold: 10 },
    isActive: true,
    complementarySkus: ['ACM-ACC-003', 'ACM-ACC-004'],
    substituteSkus: ['ACM-AUD-002'],
  },
  {
    sku: 'ACM-AUD-002',
    name: 'Mid-Range Wireless Headphones',
    description: 'Comfortable wireless over-ear headphones offering strong everyday audio performance at a mid-range price.',
    category: 'Audio',
    attributes: { color: 'Black', connectivity: 'Bluetooth 5.1', batteryLifeHours: 20, noiseCancellation: false },
    price: 249900,
    cost: 174900,
    inventory: { quantity: 60, trackInventory: true, lowStockThreshold: 15 },
    isActive: true,
    complementarySkus: ['ACM-ACC-003', 'ACM-ACC-004'],
    substituteSkus: ['ACM-AUD-001'],
  },
  {
    sku: 'ACM-ACC-003',
    name: 'Headphone Carrying Case',
    description: 'Rigid EVA carrying case that protects over-ear headphones during travel.',
    category: 'Accessories',
    attributes: { material: 'Hard Shell EVA', color: 'Black' },
    price: 79900,
    cost: 39900,
    inventory: { quantity: 120, trackInventory: true, lowStockThreshold: 25 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: [],
  },
  {
    sku: 'ACM-ACC-004',
    name: 'USB-C Audio Adapter',
    description: 'Compact USB-C to 3.5mm adapter for connecting wired headphones to USB-C only devices.',
    category: 'Accessories',
    attributes: { connector: 'USB-C to 3.5mm', color: 'Space Grey' },
    price: 49900,
    cost: 19900,
    inventory: { quantity: 150, trackInventory: true, lowStockThreshold: 30 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: [],
  },
  {
    sku: 'ACM-CMP-005',
    name: 'UltraBook Pro 14" Laptop',
    description: '14-inch ultraportable laptop built for professionals who need performance without the bulk.',
    category: 'Computing',
    attributes: { processor: 'Intel Core i7-1355U', ramGB: 16, storageGB: 512, displayInch: 14 },
    price: 4799900,
    cost: 3599900,
    inventory: { quantity: 15, trackInventory: true, lowStockThreshold: 5 },
    isActive: true,
    complementarySkus: ['ACM-ACC-006', 'ACM-ACC-007'],
    substituteSkus: [],
  },
  {
    sku: 'ACM-ACC-006',
    name: 'Aluminum Laptop Stand',
    description: 'Adjustable aluminum stand that raises a laptop to eye level for better posture during long work sessions.',
    category: 'Accessories',
    attributes: { material: 'Aluminum', adjustable: true, compatibleSizeInch: '11-16' },
    price: 199900,
    cost: 99900,
    inventory: { quantity: 80, trackInventory: true, lowStockThreshold: 20 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: [],
  },
  {
    sku: 'ACM-ACC-007',
    name: 'Wireless Mouse',
    description: 'Ergonomic wireless mouse with dual 2.4GHz and Bluetooth connectivity for desktop and travel use.',
    category: 'Accessories',
    attributes: { connectivity: '2.4GHz + Bluetooth', dpi: 4000, color: 'Black' },
    price: 129900,
    cost: 59900,
    inventory: { quantity: 100, trackInventory: true, lowStockThreshold: 25 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: [],
  },
  {
    sku: 'ACM-WER-008',
    name: 'Smart Fitness Watch',
    description: 'Premium fitness smartwatch with AMOLED display, continuous heart-rate tracking, and 7-day battery life.',
    category: 'Wearables',
    attributes: { displayType: 'AMOLED', batteryLifeDays: 7, waterResistance: '5 ATM' },
    price: 1299900,
    cost: 899900,
    inventory: { quantity: 3, trackInventory: true, lowStockThreshold: 5 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: ['ACM-WER-009'],
  },
  {
    sku: 'ACM-WER-009',
    name: 'Fitness Band Lite',
    description: 'Lightweight fitness band offering core health tracking at an accessible price point.',
    category: 'Wearables',
    attributes: { displayType: 'Monochrome OLED', batteryLifeDays: 14, waterResistance: '3 ATM' },
    price: 399900,
    cost: 249900,
    inventory: { quantity: 90, trackInventory: true, lowStockThreshold: 20 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: ['ACM-WER-008'],
  },
];

export interface CustomerSeed {
  customerRef: string;
  displayName: string;
}

export const CUSTOMER_SEEDS: CustomerSeed[] = [
  { customerRef: 'cust-priya-sharma', displayName: 'Priya Sharma' },
  { customerRef: 'cust-rahul-verma', displayName: 'Rahul Verma' },
  { customerRef: 'cust-ananya-iyer', displayName: 'Ananya Iyer' },
  { customerRef: 'cust-kavita-nair', displayName: 'Kavita Nair' },
];

export interface HistoricalOrderLineItemSeed {
  sku: string;
  quantity: number;
  unitPriceOverride?: number;
  unitCostOverride?: number;
}

export interface HistoricalOrderSeed {
  seedKey: string;
  customerRef: string;
  strategy: Strategy;
  items: HistoricalOrderLineItemSeed[];
  discountPercentage: number;
  explanation: string;
  createdAt: string;
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
}

export const HISTORICAL_ORDER_SEEDS: HistoricalOrderSeed[] = [
  {
    seedKey: 'seed-order-ananya-01',
    customerRef: 'cust-ananya-iyer',
    strategy: 'DIRECT',
    items: [{ sku: 'ACM-AUD-001', quantity: 1, unitPriceOverride: 549900, unitCostOverride: 379900 }],
    discountPercentage: 0,
    explanation: 'Direct purchase of premium headphones at the list price in effect at the time.',
    createdAt: '2026-02-05T10:00:00.000Z',
    orderStatus: 'FULFILLED',
    paymentStatus: 'CAPTURED',
  },
  {
    seedKey: 'seed-order-ananya-02',
    customerRef: 'cust-ananya-iyer',
    strategy: 'BUNDLE',
    items: [
      { sku: 'ACM-CMP-005', quantity: 1 },
      { sku: 'ACM-ACC-006', quantity: 1 },
    ],
    discountPercentage: 0,
    explanation: 'Laptop bundled with a matching stand at combined list price.',
    createdAt: '2026-03-18T11:30:00.000Z',
    orderStatus: 'FULFILLED',
    paymentStatus: 'CAPTURED',
  },
  {
    seedKey: 'seed-order-ananya-03',
    customerRef: 'cust-ananya-iyer',
    strategy: 'DISCOUNT',
    items: [{ sku: 'ACM-AUD-001', quantity: 1 }],
    discountPercentage: 5,
    explanation: 'Repeat headphone purchase with the maximum policy-allowed discount applied.',
    createdAt: '2026-05-22T09:15:00.000Z',
    orderStatus: 'FULFILLED',
    paymentStatus: 'CAPTURED',
  },
  {
    seedKey: 'seed-order-ananya-04',
    customerRef: 'cust-ananya-iyer',
    strategy: 'DIRECT',
    items: [{ sku: 'ACM-WER-008', quantity: 1 }],
    discountPercentage: 0,
    explanation: 'Direct purchase of the flagship fitness watch at list price.',
    createdAt: '2026-08-10T14:45:00.000Z',
    orderStatus: 'FULFILLED',
    paymentStatus: 'CAPTURED',
  },
  {
    seedKey: 'seed-order-rahul-01',
    customerRef: 'cust-rahul-verma',
    strategy: 'CROSS_SELL',
    items: [
      { sku: 'ACM-AUD-002', quantity: 1 },
      { sku: 'ACM-ACC-003', quantity: 1 },
    ],
    discountPercentage: 0,
    explanation: 'Mid-range headphones cross-sold with a protective carrying case.',
    createdAt: '2026-05-10T16:00:00.000Z',
    orderStatus: 'FULFILLED',
    paymentStatus: 'CAPTURED',
  },
  {
    seedKey: 'seed-order-rahul-02',
    customerRef: 'cust-rahul-verma',
    strategy: 'BUNDLE',
    items: [
      { sku: 'ACM-ACC-007', quantity: 1 },
      { sku: 'ACM-ACC-006', quantity: 1 },
    ],
    discountPercentage: 0,
    explanation: 'Desk-accessory bundle of a wireless mouse and laptop stand.',
    createdAt: '2026-06-15T12:20:00.000Z',
    orderStatus: 'FULFILLED',
    paymentStatus: 'CAPTURED',
  },
  {
    seedKey: 'seed-order-rahul-03',
    customerRef: 'cust-rahul-verma',
    strategy: 'DISCOUNT',
    items: [{ sku: 'ACM-ACC-004', quantity: 2 }],
    discountPercentage: 5,
    explanation: 'Two USB-C audio adapters purchased with the maximum policy-allowed discount.',
    createdAt: '2026-07-20T08:50:00.000Z',
    orderStatus: 'FULFILLED',
    paymentStatus: 'CAPTURED',
  },
  {
    seedKey: 'seed-order-kavita-01',
    customerRef: 'cust-kavita-nair',
    strategy: 'DISCOUNT',
    items: [
      { sku: 'ACM-ACC-004', quantity: 1 },
      { sku: 'ACM-ACC-003', quantity: 1 },
    ],
    discountPercentage: 5,
    explanation: 'Budget accessory bundle purchased with the maximum policy-allowed discount.',
    createdAt: '2026-04-02T13:10:00.000Z',
    orderStatus: 'FULFILLED',
    paymentStatus: 'CAPTURED',
  },
  {
    seedKey: 'seed-order-kavita-02',
    customerRef: 'cust-kavita-nair',
    strategy: 'DISCOUNT',
    items: [{ sku: 'ACM-WER-009', quantity: 1 }],
    discountPercentage: 5,
    explanation: 'Entry-level fitness band purchased with the maximum policy-allowed discount.',
    createdAt: '2026-07-01T17:40:00.000Z',
    orderStatus: 'FULFILLED',
    paymentStatus: 'CAPTURED',
  },
];
```

- [ ] **Step 2: Compile check**

Run: `npx tsc --noEmit`
Expected: no errors in this file (other files may still error until Task 2 lands).

- [ ] **Step 3: Commit** (skipped — repository has no `.git`; verify with `git status` before attempting)

---

### Task 2: Seed script

**Files:**
- Create: `src/seed/seed.ts`
- Modify: `package.json` (add `"seed"` script)

**Interfaces:**
- Consumes: everything from Task 1's `seed-data.ts`; `Merchant`, `Product`, `Customer`, `MerchantPolicy`, `Offer`, `Order` models and their attrs types from `../models`; `connectDatabase`/`disconnectDatabase`/`env` from `../config`; `logger` from `../utils/logger`.
- Produces: a runnable script with no exports (entry point only).

- [ ] **Step 1: Write `src/seed/seed.ts`**

```ts
import { Types } from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../config';
import { logger } from '../utils/logger';
import {
  Merchant,
  Product,
  Customer,
  MerchantPolicy,
  Offer,
  Order,
  type ProductAttrs,
} from '../models';
import {
  MERCHANT_SEED,
  MERCHANT_POLICY_SEED,
  PRODUCT_SEEDS,
  CUSTOMER_SEEDS,
  HISTORICAL_ORDER_SEEDS,
} from './seed-data';

async function seedMerchant() {
  const merchant = await Merchant.findOneAndUpdate(
    { merchantCode: MERCHANT_SEED.merchantCode },
    { $set: MERCHANT_SEED },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  logger.info(`Merchant ready: ${merchant.name} (${merchant._id.toString()})`);
  return merchant;
}

async function seedMerchantPolicy(merchantId: Types.ObjectId) {
  const policy = await MerchantPolicy.findOneAndUpdate(
    { merchantId, isActive: true },
    { $set: { merchantId, ...MERCHANT_POLICY_SEED } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  logger.info(`MerchantPolicy ready: ${policy._id.toString()}`);
  return policy;
}

async function seedProducts(merchantId: Types.ObjectId): Promise<Map<string, Types.ObjectId>> {
  const skuToId = new Map<string, Types.ObjectId>();

  for (const seed of PRODUCT_SEEDS) {
    const doc: Omit<ProductAttrs, 'complementaryProducts' | 'substituteProducts'> = {
      merchantId,
      sku: seed.sku,
      name: seed.name,
      description: seed.description,
      category: seed.category,
      attributes: seed.attributes,
      price: seed.price,
      cost: seed.cost,
      inventory: seed.inventory,
      isActive: seed.isActive,
    };

    const product = await Product.findOneAndUpdate(
      { merchantId, sku: seed.sku },
      { $set: doc },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    skuToId.set(seed.sku, product._id as Types.ObjectId);
  }

  logger.info(`Products ready: ${skuToId.size}`);
  return skuToId;
}

async function resolveProductRelationships(skuToId: Map<string, Types.ObjectId>): Promise<void> {
  for (const seed of PRODUCT_SEEDS) {
    const productId = skuToId.get(seed.sku);
    if (!productId) {
      throw new Error(`Product not found for SKU ${seed.sku} while resolving relationships`);
    }

    const complementaryProducts = seed.complementarySkus.map((sku) => {
      const id = skuToId.get(sku);
      if (!id) {
        throw new Error(`Complementary SKU ${sku} referenced by ${seed.sku} was not seeded`);
      }
      return id;
    });

    const substituteProducts = seed.substituteSkus.map((sku) => {
      const id = skuToId.get(sku);
      if (!id) {
        throw new Error(`Substitute SKU ${sku} referenced by ${seed.sku} was not seeded`);
      }
      return id;
    });

    await Product.updateOne({ _id: productId }, { $set: { complementaryProducts, substituteProducts } });
  }

  logger.info('Product relationships resolved');
}

async function seedCustomers(merchantId: Types.ObjectId): Promise<Map<string, Types.ObjectId>> {
  const refToId = new Map<string, Types.ObjectId>();

  for (const seed of CUSTOMER_SEEDS) {
    const customer = await Customer.findOneAndUpdate(
      { merchantId, customerRef: seed.customerRef },
      { $set: { merchantId, customerRef: seed.customerRef, displayName: seed.displayName } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    refToId.set(seed.customerRef, customer._id as Types.ObjectId);
  }

  logger.info(`Customers ready: ${refToId.size}`);
  return refToId;
}

async function seedHistoricalOffersAndOrders(
  merchantId: Types.ObjectId,
  policyId: Types.ObjectId,
  skuToId: Map<string, Types.ObjectId>,
  customerRefToId: Map<string, Types.ObjectId>,
): Promise<{ created: number; skipped: number }> {
  let created = 0;
  let skipped = 0;

  for (const seed of HISTORICAL_ORDER_SEEDS) {
    const existingOrder = await Order.findOne({ 'razorpay.orderId': seed.seedKey });
    if (existingOrder) {
      skipped += 1;
      continue;
    }

    const customerId = customerRefToId.get(seed.customerRef);
    if (!customerId) {
      throw new Error(`Customer ref ${seed.customerRef} not found for historical order ${seed.seedKey}`);
    }

    const lineItems = seed.items.map((item) => {
      const product = PRODUCT_SEEDS.find((p) => p.sku === item.sku);
      if (!product) {
        throw new Error(`SKU ${item.sku} not found in PRODUCT_SEEDS for historical order ${seed.seedKey}`);
      }
      const productId = skuToId.get(item.sku);
      if (!productId) {
        throw new Error(`Product id for SKU ${item.sku} not resolved for historical order ${seed.seedKey}`);
      }

      return {
        productId,
        name: product.name,
        quantity: item.quantity,
        unitPrice: item.unitPriceOverride ?? product.price,
        unitCost: item.unitCostOverride ?? product.cost,
      };
    });

    const originalAmount = lineItems.reduce((sum, li) => sum + li.unitPrice * li.quantity, 0);
    const discountAmount = Math.round((originalAmount * seed.discountPercentage) / 100);
    const finalAmount = originalAmount - discountAmount;
    const totalCost = lineItems.reduce((sum, li) => sum + li.unitCost * li.quantity, 0);
    const expectedMarginAmount = finalAmount - totalCost;
    const expectedMarginPercent = finalAmount === 0 ? 0 : (expectedMarginAmount / finalAmount) * 100;

    const createdAt = new Date(seed.createdAt);

    const offer = new Offer({
      merchantId,
      customerId,
      policyId,
      strategy: seed.strategy,
      lineItems,
      originalAmount,
      discountAmount,
      finalAmount,
      expectedMarginAmount,
      expectedMarginPercent,
      explanation: seed.explanation,
      policyValidation: { passed: true, violations: [], checkedAt: createdAt },
      status: 'ACCEPTED',
      createdAt,
      updatedAt: createdAt,
    });
    await offer.save({ timestamps: false });

    const order = new Order({
      merchantId,
      customerId,
      offerId: offer._id,
      lineItems,
      amount: finalAmount,
      currency: 'INR',
      orderStatus: seed.orderStatus,
      paymentStatus: seed.paymentStatus,
      razorpay: { orderId: seed.seedKey, paymentId: seed.seedKey.replace('seed-order-', 'seed-payment-') },
      createdAt,
      updatedAt: createdAt,
    });
    await order.save({ timestamps: false });

    created += 1;
  }

  logger.info(`Historical offers/orders: ${created} created, ${skipped} already present`);
  return { created, skipped };
}

async function recomputeCustomerStats(merchantId: Types.ObjectId, customerRefToId: Map<string, Types.ObjectId>): Promise<void> {
  for (const [, customerId] of customerRefToId) {
    const [agg] = await Order.aggregate<{
      _id: null;
      totalOrders: number;
      totalSpend: number;
      firstOrderAt: Date;
      lastOrderAt: Date;
    }>([
      { $match: { merchantId, customerId } },
      {
        $group: {
          _id: null,
          totalOrders: { $sum: 1 },
          totalSpend: { $sum: '$amount' },
          firstOrderAt: { $min: '$createdAt' },
          lastOrderAt: { $max: '$createdAt' },
        },
      },
    ]);

    if (!agg) {
      continue;
    }

    await Customer.updateOne(
      { _id: customerId },
      {
        $set: {
          stats: {
            totalOrders: agg.totalOrders,
            totalSpend: agg.totalSpend,
            firstOrderAt: agg.firstOrderAt,
            lastOrderAt: agg.lastOrderAt,
          },
        },
      },
    );
  }

  logger.info('Customer stats recomputed from historical orders');
}

async function main(): Promise<void> {
  await connectDatabase();

  const merchant = await seedMerchant();
  const merchantId = merchant._id as Types.ObjectId;

  const policy = await seedMerchantPolicy(merchantId);
  const policyId = policy._id as Types.ObjectId;

  const skuToId = await seedProducts(merchantId);
  await resolveProductRelationships(skuToId);

  const customerRefToId = await seedCustomers(merchantId);

  await seedHistoricalOffersAndOrders(merchantId, policyId, skuToId, customerRefToId);
  await recomputeCustomerStats(merchantId, customerRefToId);

  logger.info('Seed complete');
}

main()
  .catch((error) => {
    logger.error('Seed failed', error);
    process.exitCode = 1;
  })
  .finally(() => {
    void disconnectDatabase();
  });
```

- [ ] **Step 2: Add the `seed` script to `package.json`**

```json
"seed": "tsx src/seed/seed.ts"
```

- [ ] **Step 3: Compile check**

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 4: Run the seed against the local MongoDB instance**

Run: `npm run seed`
Expected: log lines for Merchant, MerchantPolicy, Products (9), Customers (4), "9 created, 0 already present", stats recomputed, "Seed complete", exit code 0.

- [ ] **Step 5: Re-run the seed to verify idempotency**

Run: `npm run seed`
Expected: same log lines except "0 created, 9 already present"; document counts in each collection unchanged (verified in Task 3).

- [ ] **Step 6: Commit** (skipped — no `.git` in this repository)

---

### Task 3: Verification

**Files:** none created; read-only checks against the live `sellos` database and the existing test/typecheck tooling.

- [ ] **Step 1: Verify document counts and referential integrity**

Run a one-off `tsx -e` (or a short throwaway script, deleted afterward) that connects via the same config, then for each collection: counts documents, confirms every `ObjectId` reference (`Product.merchantId`, `Product.complementaryProducts/substituteProducts`, `Customer.merchantId`, `MerchantPolicy.merchantId`, `Offer.merchantId/customerId/policyId`, `Order.merchantId/customerId/offerId`) resolves to a document that exists in the corresponding collection.

Expected: 1 Merchant, 1 active MerchantPolicy, 9 Products, 4 Customers, 9 Offers, 9 Orders; zero dangling references.

- [ ] **Step 2: Verify monetary integers and snapshot independence**

Confirm every monetary field (`Product.price/cost`, `Offer.originalAmount/discountAmount/finalAmount/expectedMarginAmount`, `Order.amount`, every `lineItems[].unitPrice/unitCost`) is `Number.isInteger`. Confirm the `seed-order-ananya-01` line item's `unitPrice` (549900) differs from the current `ACM-AUD-001` product price (499900), proving the snapshot isn't recomputed from the live product.

- [ ] **Step 3: Run typecheck, lint, and the existing model test suite**

Run: `npx tsc --noEmit && npx eslint src && npm test`
Expected: all clean/passing (seeding must not have touched anything the model tests depend on).

---

## Self-review notes

- Every dataset requirement from the task is covered: 1 merchant, 1 active policy with the exact specified limits, 9 products (within "8–10") with realistic fields and both complementary/substitute relationships, 4 customers with distinct profiles, 9 historical Offer+Order pairs backing 3 of the 4 customers' stats, all 4 named demo scenarios supported by the catalog economics.
- Idempotency: Merchant/Product/Customer/MerchantPolicy use `findOneAndUpdate` keyed on their natural unique business key (`merchantCode`, `{merchantId,sku}`, `{merchantId,customerRef}`, `{merchantId,isActive}`); historical Offer/Order pairs use a check-then-create pattern keyed on the synthetic `razorpay.orderId`, since no natural business key exists on those schemas.
- No schema/model file is touched. No controller/service/route/agent code is added.
- Deviation to flag in the final report: the task's illustrative laptop/headphone bundle example was adjusted (laptop priced at ₹47,999 instead of a higher premium figure) specifically so that a single-offer bundle stays under the ₹50,000 `maxOfferAmount` ceiling — keeping the historical data policy-compliant was judged more important than hitting a specific unstated price point, since the task's fixed policy numbers were non-negotiable.
