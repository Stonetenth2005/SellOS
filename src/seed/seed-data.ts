import type { BusinessObjective, Strategy, OrderStatus, PaymentStatus } from '../models';

export interface MerchantSeed {
  merchantCode: string;
  name: string;
  description: string;
  currency: string;
  businessObjective: BusinessObjective;
  isActive: boolean;
}

export interface MerchantPolicySeed {
  maxDiscountPercentage: number;
  minMarginPercentage: number;
  maxBundleSize: number;
  maxOfferAmount: number;
  maxTransactionValue: number;
  allowedStrategies: Strategy[];
  requiresCustomerApproval: boolean;
  isActive: boolean;
}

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

/**
 * One merchant's full catalogue for the demo marketplace — see
 * docs/decision-contract.md's demo-catalogue section for how each product
 * maps onto a specific natural-language demo scenario (exact match, normal
 * negotiation, substitution, cross-sell/bundle, budget failure, tight
 * negotiation, tenant isolation, out-of-stock/inactive).
 */
export interface MerchantCatalogSeed {
  merchant: MerchantSeed;
  policy: MerchantPolicySeed;
  products: ProductSeed[];
}

// ============================================================================
// MERCHANT A — "Acme Electronics" — the primary/demo merchant (DEMO_MERCHANT_ID)
// ============================================================================
//
// Policy: 5% max discount. Every scenario below is computed against this
// figure — see the inline "min achievable price" note on each product that
// exists specifically to demonstrate a scenario.

export const MERCHANT_A_POLICY: MerchantPolicySeed = {
  maxDiscountPercentage: 5,
  minMarginPercentage: 20,
  maxBundleSize: 3,
  // Raised from 5000000 to 10000000 (matching maxTransactionValue) after live
  // end-to-end validation found the original ₹50,000 ceiling made the
  // Premium Creator Laptop (₹79,999, added for the budget-failure scenario)
  // unsellable at ANY price — the cross-sell/bundle scenario (laptop +
  // sleeve, ₹81,298) needs headroom above the laptop's own list price.
  maxOfferAmount: 10000000,
  maxTransactionValue: 10000000,
  allowedStrategies: ['DIRECT', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT'] as Strategy[],
  requiresCustomerApproval: true,
  isActive: true,
};

export const MERCHANT_A_PRODUCTS: ProductSeed[] = [
  // --- Existing products (UNCHANGED — candidate-generator.service.test.ts
  // pins exact complementary/substitute/bundle results against these) -------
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

  // --- New products for this demo-data pass --------------------------------

  // SCENARIO: SUBSTITUTION. Requested product is INACTIVE (unavailable);
  // its substitute is active and semantically similar (same category, both
  // "noise cancelling headphones" in their description).
  {
    sku: 'ACM-AUD-010',
    name: 'Premium Noise Cancelling Headphones',
    description:
      'Flagship noise cancelling headphones with studio-grade sound and adaptive ANC — currently unavailable pending restock.',
    category: 'Audio',
    attributes: { color: 'Graphite', connectivity: 'Bluetooth 5.3', batteryLifeHours: 35, noiseCancellation: true },
    price: 899900,
    cost: 599900,
    inventory: { quantity: 0, trackInventory: true, lowStockThreshold: 10 },
    isActive: false,
    complementarySkus: [],
    substituteSkus: ['ACM-AUD-011'],
  },
  {
    sku: 'ACM-AUD-011',
    name: 'SoundMax ANC Headphones',
    description:
      'Over-ear noise cancelling headphones with premium sound quality, adaptive ANC, and 25-hour battery life.',
    category: 'Audio',
    attributes: { color: 'Black', connectivity: 'Bluetooth 5.2', batteryLifeHours: 25, noiseCancellation: true },
    price: 799900, // min achievable at 5% discount: 759905 — comfortably under an ₹8,000 budget
    cost: 519900,
    inventory: { quantity: 35, trackInventory: true, lowStockThreshold: 10 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: ['ACM-AUD-010'],
  },

  // SCENARIO: EXACT / CHEAP MATCH. Already comfortably within a ₹2,500
  // budget — no discount needed at all.
  {
    sku: 'ACM-AUD-012',
    name: 'Wireless Earbuds',
    description: 'Compact true wireless earbuds with a secure fit and a compact charging case for everyday listening.',
    category: 'Audio',
    attributes: { color: 'White', connectivity: 'Bluetooth 5.2', batteryLifeHours: 6, waterResistance: 'IPX4' },
    price: 199900, // ₹1,999 — well under a ₹2,500 budget, no negotiation required
    cost: 119900,
    inventory: { quantity: 100, trackInventory: true, lowStockThreshold: 20 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: ['ACM-AUD-013'],
  },
  {
    sku: 'ACM-AUD-013',
    name: 'Sport Earbuds',
    description: 'Sweat-resistant wireless earbuds designed for running and workouts, with secure ear hooks.',
    category: 'Audio',
    attributes: { color: 'Red', connectivity: 'Bluetooth 5.2', batteryLifeHours: 8, waterResistance: 'IPX7' },
    price: 149900,
    cost: 89900,
    inventory: { quantity: 80, trackInventory: true, lowStockThreshold: 20 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: ['ACM-AUD-012'],
  },

  // SCENARIO: BUDGET FAILURE. price 7999900 x (1 - 5%) = 7599905 — always
  // above a ₹45,000 (4500000) budget. Mathematically guaranteed BUDGET_EXCEEDED.
  {
    sku: 'ACM-CMP-014',
    name: 'Premium Creator Laptop',
    description:
      'High-performance premium laptop for video editing and content creation, with discrete graphics and a 4K display.',
    category: 'Computing',
    attributes: { processor: 'Intel Core i9-13900H', ramGB: 32, storageGB: 1024, displayInch: 16, gpu: 'RTX 4070' },
    price: 7999900,
    cost: 5999900,
    inventory: { quantity: 10, trackInventory: true, lowStockThreshold: 3 },
    isActive: true,
    complementarySkus: ['ACM-ACC-018'],
    substituteSkus: [],
  },

  // SCENARIO: TIGHT / "NEGOTIATION FAILURE" candidate. price 629900 x (1 -
  // 5%) = 598405 — a ₹6,000 (600000) budget requires ~4.75% discount, right
  // at the edge of the policy cap. Mathematically solvable (unlike the
  // budget-failure product above), so the actual outcome (AGREED narrowly,
  // or NO_AGREEMENT if the live agents don't converge within the turn
  // budget) depends on real LLM negotiation behavior — see
  // docs/decision-contract.md's demo-catalogue section for why this cannot
  // be made deterministic by seed data alone.
  {
    sku: 'ACM-WER-015',
    name: 'Advanced Running Watch',
    description: 'GPS running watch with advanced training metrics, VO2 max tracking, and multi-day battery life.',
    category: 'Wearables',
    attributes: { displayType: 'AMOLED', batteryLifeDays: 10, gps: true, waterResistance: '5 ATM' },
    price: 629900,
    cost: 419900,
    inventory: { quantity: 25, trackInventory: true, lowStockThreshold: 8 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: [],
  },

  // SCENARIO: MULTI-MERCHANT / TENANT ISOLATION. Same product name as
  // Merchant B's NOVA-AUD-001, different price/merchant — see
  // MERCHANT_B_PRODUCTS below.
  {
    sku: 'ACM-AUD-016',
    name: 'SoundMax Wireless Headphones',
    description: 'Reliable everyday wireless headphones from the SoundMax line, balancing comfort and sound quality.',
    category: 'Audio',
    attributes: { color: 'Blue', connectivity: 'Bluetooth 5.1', batteryLifeHours: 22, noiseCancellation: false },
    price: 499900, // ₹4,999 — Merchant A's price for this product line
    cost: 329900,
    inventory: { quantity: 30, trackInventory: true, lowStockThreshold: 10 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: [],
  },

  // SCENARIO: OUT-OF-STOCK. isActive: true but inventory.quantity: 0 — must
  // be filtered out identically to an inactive product.
  {
    sku: 'ACM-AUD-017',
    name: 'Bass Pro Wireless Headphones',
    description: 'Bass-forward wireless over-ear headphones tuned for electronic and hip-hop genres.',
    category: 'Audio',
    attributes: { color: 'Red', connectivity: 'Bluetooth 5.1', batteryLifeHours: 18, noiseCancellation: false },
    price: 399900,
    cost: 259900,
    inventory: { quantity: 0, trackInventory: true, lowStockThreshold: 10 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: [],
  },

  // SCENARIO: CROSS-SELL / BUNDLE partner for the Premium Creator Laptop
  // (deliberately NOT added to ACM-CMP-005's existing complementarySkus —
  // candidate-generator.service.test.ts pins that product's exact bundle
  // size/partners).
  {
    sku: 'ACM-ACC-018',
    name: '15-inch Laptop Sleeve',
    description: 'Padded protective sleeve sized for 14-16 inch laptops, with a soft interior lining.',
    category: 'Accessories',
    attributes: { material: 'Neoprene', compatibleSizeInch: '14-16', color: 'Grey' },
    price: 129900,
    cost: 59900,
    inventory: { quantity: 70, trackInventory: true, lowStockThreshold: 15 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: [],
  },
];

export const MERCHANT_A_SEED: MerchantCatalogSeed = {
  merchant: {
    merchantCode: 'acme-electronics',
    name: 'Acme Electronics',
    description:
      'Consumer electronics retailer specializing in premium and mid-range audio, computing, and wearable products.',
    currency: 'INR',
    businessObjective: 'MAXIMIZE_REVENUE',
    isActive: true,
  },
  policy: MERCHANT_A_POLICY,
  products: MERCHANT_A_PRODUCTS,
};

// ============================================================================
// MERCHANT B — "Nova Gadgets" — a separate tenant, for tenant-isolation demos
// ============================================================================
//
// Deliberately different policy (8% max discount, no BUNDLE/SUBSTITUTE
// strategy, smaller transaction ceilings) and a different catalogue focus
// (smartphones, budget audio, fitness) — a genuinely different marketplace
// vendor, not a mirror of Merchant A.

export const MERCHANT_B_POLICY: MerchantPolicySeed = {
  maxDiscountPercentage: 8,
  minMarginPercentage: 15,
  maxBundleSize: 2,
  maxOfferAmount: 2000000,
  maxTransactionValue: 5000000,
  allowedStrategies: ['DIRECT', 'CROSS_SELL', 'DISCOUNT'] as Strategy[],
  requiresCustomerApproval: false,
  isActive: true,
};

export const MERCHANT_B_PRODUCTS: ProductSeed[] = [
  // SCENARIO: MULTI-MERCHANT / TENANT ISOLATION counterpart to Merchant A's
  // ACM-AUD-016 — same product name, different price, different merchant.
  {
    sku: 'NOVA-AUD-001',
    name: 'SoundMax Wireless Headphones',
    description: 'Reliable everyday wireless headphones from the SoundMax line, sold through the Nova Gadgets marketplace.',
    category: 'Audio',
    attributes: { color: 'Black', connectivity: 'Bluetooth 5.1', batteryLifeHours: 22, noiseCancellation: false },
    price: 469900, // ₹4,699 — deliberately different from Merchant A's ₹4,999 for the same product name
    cost: 299900,
    inventory: { quantity: 20, trackInventory: true, lowStockThreshold: 5 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: [],
  },
  {
    sku: 'NOVA-AUD-002',
    name: 'BudgetBeats Wireless Earbuds',
    description: 'Affordable true wireless earbuds with solid battery life for everyday use.',
    category: 'Audio',
    attributes: { color: 'White', connectivity: 'Bluetooth 5.1', batteryLifeHours: 5 },
    price: 129900,
    cost: 69900,
    inventory: { quantity: 60, trackInventory: true, lowStockThreshold: 15 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: [],
  },
  {
    sku: 'NOVA-PHN-003',
    name: 'Nova Smartphone Lite',
    description: 'Entry-level smartphone with a large display and all-day battery life.',
    category: 'Smartphones',
    attributes: { ramGB: 6, storageGB: 128, displayInch: 6.5 },
    price: 1499900,
    cost: 1099900,
    inventory: { quantity: 25, trackInventory: true, lowStockThreshold: 5 },
    isActive: true,
    complementarySkus: ['NOVA-ACC-006'],
    substituteSkus: [],
  },
  {
    sku: 'NOVA-PHN-004',
    name: 'Nova Smartphone Pro',
    description: 'Flagship smartphone with a high-refresh display, triple camera system, and fast charging.',
    category: 'Smartphones',
    attributes: { ramGB: 12, storageGB: 256, displayInch: 6.7 },
    price: 2899900,
    cost: 2099900,
    inventory: { quantity: 12, trackInventory: true, lowStockThreshold: 3 },
    isActive: true,
    complementarySkus: ['NOVA-ACC-006'],
    substituteSkus: [],
  },
  {
    sku: 'NOVA-FIT-005',
    name: 'Nova Yoga Mat',
    description: 'Non-slip yoga mat with extra cushioning for home workouts.',
    category: 'Fitness',
    attributes: { material: 'TPE', thicknessMm: 6 },
    price: 89900,
    cost: 39900,
    inventory: { quantity: 50, trackInventory: true, lowStockThreshold: 10 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: [],
  },
  {
    sku: 'NOVA-ACC-006',
    name: 'Nova Phone Case',
    description: 'Shock-absorbing protective case compatible with Nova smartphones.',
    category: 'Accessories',
    attributes: { material: 'TPU', color: 'Clear' },
    price: 39900,
    cost: 14900,
    inventory: { quantity: 100, trackInventory: true, lowStockThreshold: 20 },
    isActive: true,
    complementarySkus: [],
    substituteSkus: [],
  },
];

export const MERCHANT_B_SEED: MerchantCatalogSeed = {
  merchant: {
    merchantCode: 'nova-gadgets',
    name: 'Nova Gadgets',
    description: 'Budget-friendly electronics marketplace specializing in smartphones, audio, and fitness accessories.',
    currency: 'INR',
    businessObjective: 'MAXIMIZE_REVENUE',
    isActive: true,
  },
  policy: MERCHANT_B_POLICY,
  products: MERCHANT_B_PRODUCTS,
};

/** All merchants this seed script provisions — Merchant A is always first/primary. */
export const MERCHANT_CATALOG_SEEDS: MerchantCatalogSeed[] = [MERCHANT_A_SEED, MERCHANT_B_SEED];

// --- Backward-compatible flat aliases (Merchant A) ---------------------------
// candidate-generator.service.test.ts imports these two directly to build a
// DecisionInput straight from the real seed data — kept exactly as before so
// that test needs no changes.
export const MERCHANT_SEED = MERCHANT_A_SEED.merchant;
export const MERCHANT_POLICY_SEED = MERCHANT_A_POLICY;
export const PRODUCT_SEEDS = MERCHANT_A_PRODUCTS;

export interface CustomerSeed {
  customerRef: string;
  displayName: string;
}

/**
 * All belong to Merchant A — Merchant B intentionally has no seeded
 * customers (see docs/decision-contract.md's demo-catalogue section on
 * why the demo/negotiation/authorization flow is scoped to Merchant A only).
 * `cust-priya-sharma` is THE demo customer (see DEMO_CUSTOMER_REF below) —
 * deliberately the one with no historical orders, so her
 * recentPurchaseHistory/stats start clean for a live demo run.
 */
export const CUSTOMER_SEEDS: CustomerSeed[] = [
  { customerRef: 'cust-priya-sharma', displayName: 'Priya Sharma' },
  { customerRef: 'cust-rahul-verma', displayName: 'Rahul Verma' },
  { customerRef: 'cust-ananya-iyer', displayName: 'Ananya Iyer' },
  { customerRef: 'cust-kavita-nair', displayName: 'Kavita Nair' },
];

/** The customerRef the seed script highlights as "the" demo customer. */
export const DEMO_CUSTOMER_REF = 'cust-priya-sharma';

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

/**
 * Printed by the seed script as ready-to-paste natural-language demo
 * prompts — see docs/decision-contract.md's demo-catalogue section for the
 * exact economics behind each one. Two are explicitly flagged as
 * non-deterministic (depend on live LLM negotiation behavior, not seed data).
 */
export const RECOMMENDED_DEMO_PROMPTS: Array<{ label: string; prompt: string; note?: string }> = [
  { label: 'GOLDEN / NORMAL NEGOTIATION', prompt: 'I want good wireless headphones under ₹4,800 with long battery life' },
  { label: 'EXACT / CHEAP MATCH', prompt: 'I want wireless earbuds under ₹2,500' },
  {
    label: 'SUBSTITUTION',
    prompt: 'I want premium noise cancelling headphones under ₹8,000',
    note: 'The exact match is unavailable — the catalogue search should resolve to the active SoundMax ANC Headphones substitute.',
  },
  {
    label: 'BUDGET FAILURE (deterministic)',
    prompt: 'I want a premium creator laptop under ₹45,000',
    note: 'Mathematically impossible even at the maximum 5% discount — must end in BUDGET_EXCEEDED, never a fabricated offer.',
  },
  {
    label: 'TIGHT NEGOTIATION (non-deterministic — depends on live agent behavior)',
    prompt: 'I want a running watch under ₹6,000',
    note: 'Requires ~4.75% discount, right at the 5% policy edge — may AGREE narrowly or end in NO_AGREEMENT depending on the live LLM turn loop; this cannot be guaranteed by seed data alone.',
  },
  {
    label: 'CROSS-SELL / BUNDLE',
    prompt: 'I want a premium creator laptop and something to protect it',
    note: 'Whether the merchant agent actually proposes BUNDLE/CROSS_SELL for the Laptop Sleeve is the live agent\'s own choice — the complementary relationship exists in the catalogue either way.',
  },
  {
    label: 'MULTI-MERCHANT / TENANT ISOLATION',
    prompt: 'I want SoundMax wireless headphones under ₹4,999',
    note: 'Run against DEMO_MERCHANT_ID (Merchant A) — resolves ONLY Acme Electronics\' ₹4,999 product, never Nova Gadgets\' ₹4,699 one. See the seed script\'s own automated cross-tenant check.',
  },
];
