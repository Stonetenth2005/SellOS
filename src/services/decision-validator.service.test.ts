import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { validateCommercialDecision } from './decision-validator.service';
import type {
  AgentProposal,
  AgentProposalLineItem,
  DecisionInput,
  DecisionPolicy,
  DecisionProduct,
} from '../types/decision-contract.types';

function buildPolicy(overrides: Partial<DecisionPolicy> = {}): DecisionPolicy {
  return {
    policyId: new Types.ObjectId(),
    maxDiscountPercentage: 5,
    minMarginPercentage: 20,
    maxBundleSize: 3,
    maxOfferAmount: 5000000,
    maxTransactionValue: 10000000,
    allowedStrategies: ['DIRECT', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT'],
    requiresCustomerApproval: true,
    ...overrides,
  };
}

function buildProduct(overrides: Partial<DecisionProduct> = {}): DecisionProduct {
  return {
    productId: new Types.ObjectId(),
    name: 'Premium Wireless Headphones',
    category: 'Audio',
    attributes: {},
    price: 499900,
    cost: 349900,
    isActive: true,
    inventory: { quantity: 40, trackInventory: true, lowStockThreshold: 10 },
    complementaryProducts: [],
    substituteProducts: [],
    ...overrides,
  };
}

function buildDecisionInput(products: DecisionProduct[], policyOverrides: Partial<DecisionPolicy> = {}): DecisionInput {
  return {
    merchantId: new Types.ObjectId(),
    merchant: { businessObjective: 'BALANCED', currency: 'INR' },
    policy: buildPolicy(policyOverrides),
    requestedItems: products.map((p) => ({ productId: p.productId, quantity: 1 })),
    products,
  };
}

function buildProposal(overrides: Partial<AgentProposal> = {}): AgentProposal {
  return {
    strategy: 'DIRECT',
    lineItems: [],
    proposedDiscountPercentage: 0,
    explanation: 'Test proposal',
    ...overrides,
  };
}

function lineItem(product: DecisionProduct, quantity = 1): AgentProposalLineItem {
  return { productId: product.productId, quantity };
}

// --- Strategy ---------------------------------------------------------------

test('strategy: an allowed strategy passes', () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const proposal = buildProposal({ strategy: 'DIRECT', lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, true);
  assert.deepStrictEqual(result.violations, []);
});

test('strategy: a disallowed strategy fails with STRATEGY_NOT_ALLOWED', () => {
  const product = buildProduct();
  const input = buildDecisionInput([product], { allowedStrategies: ['DIRECT'] });
  const proposal = buildProposal({ strategy: 'SUBSTITUTE', lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  assert.ok(result.violations.some((v) => v.rule === 'STRATEGY_NOT_ALLOWED'));
});

// --- Discount -----------------------------------------------------------------

test('discount: within the policy maximum passes', () => {
  const product = buildProduct();
  const input = buildDecisionInput([product], { maxDiscountPercentage: 5 });
  const proposal = buildProposal({ lineItems: [lineItem(product)], proposedDiscountPercentage: 3 });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, true);
  assert.strictEqual(result.calculated.discountPercentage, 3);
});

test('discount: exactly at the policy limit passes', () => {
  const product = buildProduct();
  const input = buildDecisionInput([product], { maxDiscountPercentage: 5 });
  const proposal = buildProposal({ lineItems: [lineItem(product)], proposedDiscountPercentage: 5 });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, true);
  assert.strictEqual(result.calculated.discountPercentage, 5);
});

test('discount: above the policy limit fails with MAX_DISCOUNT_PERCENTAGE', () => {
  const product = buildProduct();
  const input = buildDecisionInput([product], { maxDiscountPercentage: 5 });
  const proposal = buildProposal({ lineItems: [lineItem(product)], proposedDiscountPercentage: 6 });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  const violation = result.violations.find((v) => v.rule === 'MAX_DISCOUNT_PERCENTAGE');
  assert.ok(violation);
  assert.strictEqual(violation?.observed, 6);
  assert.strictEqual(violation?.limit, 5);
});

// --- Margin ---------------------------------------------------------------------

test('margin: above the policy minimum passes', () => {
  const product = buildProduct({ price: 1000000, cost: 700000 }); // 30% margin
  const input = buildDecisionInput([product], { minMarginPercentage: 20 });
  const proposal = buildProposal({ lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, true);
  assert.strictEqual(result.calculated.expectedMarginPercent, 30);
});

test('margin: exactly at the policy minimum passes', () => {
  const product = buildProduct({ price: 1000000, cost: 800000 }); // exactly 20% margin
  const input = buildDecisionInput([product], { minMarginPercentage: 20 });
  const proposal = buildProposal({ lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, true);
  assert.strictEqual(result.calculated.expectedMarginPercent, 20);
});

test('margin: below the policy minimum fails with MIN_MARGIN_PERCENTAGE', () => {
  const product = buildProduct({ price: 1000000, cost: 850000 }); // 15% margin
  const input = buildDecisionInput([product], { minMarginPercentage: 20 });
  const proposal = buildProposal({ lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  const violation = result.violations.find((v) => v.rule === 'MIN_MARGIN_PERCENTAGE');
  assert.ok(violation);
  assert.strictEqual(violation?.observed, 15);
  assert.strictEqual(violation?.limit, 20);
});

test('margin: a negative margin is calculated correctly and rejected when below the policy floor', () => {
  const product = buildProduct({ price: 1000000, cost: 1300000 }); // cost exceeds price
  const input = buildDecisionInput([product], { minMarginPercentage: 20 });
  const proposal = buildProposal({ lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.calculated.expectedMarginAmount, -300000);
  assert.strictEqual(result.calculated.expectedMarginPercent, -30);
  assert.strictEqual(result.passed, false);
  assert.ok(result.violations.some((v) => v.rule === 'MIN_MARGIN_PERCENTAGE' && v.observed === -30));
});

// --- Amount -----------------------------------------------------------------------

test('amount: final amount within maxOfferAmount passes', () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product], { maxOfferAmount: 200000, maxTransactionValue: 200000 });
  const proposal = buildProposal({ lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, true);
});

test('amount: exactly at the maxOfferAmount ceiling passes', () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product], { maxOfferAmount: 100000, maxTransactionValue: 100000 });
  const proposal = buildProposal({ lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, true);
  assert.strictEqual(result.calculated.finalAmount, 100000);
});

test('amount: above the maxOfferAmount ceiling fails with MAX_OFFER_AMOUNT', () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product], { maxOfferAmount: 99999, maxTransactionValue: 10000000 });
  const proposal = buildProposal({ lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  const violation = result.violations.find((v) => v.rule === 'MAX_OFFER_AMOUNT');
  assert.ok(violation);
  assert.strictEqual(violation?.observed, 100000);
  assert.strictEqual(violation?.limit, 99999);
});

test('amount: above the maxTransactionValue ceiling fails with MAX_TRANSACTION_VALUE', () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product], { maxOfferAmount: 10000000, maxTransactionValue: 99999 });
  const proposal = buildProposal({ lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  assert.ok(result.violations.some((v) => v.rule === 'MAX_TRANSACTION_VALUE'));
});

// --- Bundle -------------------------------------------------------------------

test('bundle: a valid bundle size passes', () => {
  const products = [buildProduct(), buildProduct(), buildProduct()].map((p) => ({ ...p, price: 100000, cost: 50000 }));
  const input = buildDecisionInput(products, { maxBundleSize: 3 });
  const proposal = buildProposal({ strategy: 'BUNDLE', lineItems: products.map((p) => lineItem(p)) });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, true);
});

test('bundle: exceeding maxBundleSize fails with MAX_BUNDLE_SIZE', () => {
  const products = [buildProduct(), buildProduct(), buildProduct(), buildProduct()].map((p) => ({
    ...p,
    price: 100000,
    cost: 50000,
  }));
  const input = buildDecisionInput(products, { maxBundleSize: 3 });
  const proposal = buildProposal({ strategy: 'BUNDLE', lineItems: products.map((p) => lineItem(p)) });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  const violation = result.violations.find((v) => v.rule === 'MAX_BUNDLE_SIZE');
  assert.ok(violation);
  assert.strictEqual(violation?.observed, 4);
  assert.strictEqual(violation?.limit, 3);
});

test('bundle: maxBundleSize is not enforced for non-BUNDLE strategies', () => {
  const products = [buildProduct(), buildProduct(), buildProduct(), buildProduct()].map((p) => ({
    ...p,
    price: 100000,
    cost: 50000,
  }));
  const input = buildDecisionInput(products, { maxBundleSize: 3 });
  const proposal = buildProposal({ strategy: 'CROSS_SELL', lineItems: products.map((p) => lineItem(p)) });

  const result = validateCommercialDecision(input, proposal);

  assert.ok(!result.violations.some((v) => v.rule === 'MAX_BUNDLE_SIZE'));
});

// --- Line items / inventory ----------------------------------------------------

test('line items: a productId absent from the DecisionInput context is INVALID_LINE_ITEM', () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const proposal = buildProposal({ lineItems: [{ productId: new Types.ObjectId(), quantity: 1 }] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  assert.ok(result.violations.some((v) => v.rule === 'INVALID_LINE_ITEM'));
  assert.strictEqual(result.calculated.originalAmount, 0);
});

test('line items: zero, negative, and fractional quantities are all INVALID_LINE_ITEM', () => {
  const productA = buildProduct();
  const productB = buildProduct();
  const productC = buildProduct();
  const input = buildDecisionInput([productA, productB, productC]);
  const proposal = buildProposal({
    lineItems: [lineItem(productA, 0), lineItem(productB, -1), lineItem(productC, 1.5)],
  });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  const invalidCount = result.violations.filter((v) => v.rule === 'INVALID_LINE_ITEM').length;
  assert.strictEqual(invalidCount, 3);
});

test('line items: an inactive product is INVALID_LINE_ITEM', () => {
  const product = buildProduct({ isActive: false });
  const input = buildDecisionInput([product]);
  const proposal = buildProposal({ lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  assert.ok(result.violations.some((v) => v.rule === 'INVALID_LINE_ITEM'));
});

test('inventory: insufficient stock is INSUFFICIENT_INVENTORY but is still priced for observability', () => {
  const product = buildProduct({ inventory: { quantity: 2, trackInventory: true } });
  const input = buildDecisionInput([product]);
  const proposal = buildProposal({ lineItems: [lineItem(product, 5)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  const violation = result.violations.find((v) => v.rule === 'INSUFFICIENT_INVENTORY');
  assert.ok(violation);
  assert.strictEqual(violation?.observed, 5);
  assert.strictEqual(violation?.limit, 2);
  assert.strictEqual(result.calculated.originalAmount, product.price * 5);
});

test('inventory: low stock below lowStockThreshold, but still sufficient, is not a violation', () => {
  const product = buildProduct({ inventory: { quantity: 5, trackInventory: true, lowStockThreshold: 10 } });
  const input = buildDecisionInput([product]);
  const proposal = buildProposal({ lineItems: [lineItem(product, 2)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, true);
  assert.ok(!result.violations.some((v) => v.rule === 'INSUFFICIENT_INVENTORY'));
});

test('inventory: untracked inventory never triggers INSUFFICIENT_INVENTORY regardless of quantity', () => {
  const product = buildProduct({ inventory: { quantity: 0, trackInventory: false } });
  const input = buildDecisionInput([product]);
  const proposal = buildProposal({ lineItems: [lineItem(product, 1000)] });

  const result = validateCommercialDecision(input, proposal);

  assert.ok(!result.violations.some((v) => v.rule === 'INSUFFICIENT_INVENTORY'));
});

// --- NONE strategy arity --------------------------------------------------------

test('NONE strategy with no line items passes trivially with zero economics', () => {
  const input = buildDecisionInput([], { allowedStrategies: ['NONE'] });
  const proposal = buildProposal({ strategy: 'NONE', lineItems: [] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, true);
  assert.deepStrictEqual(result.calculated, {
    originalAmount: 0,
    discountAmount: 0,
    finalAmount: 0,
    discountPercentage: 0,
    expectedMarginAmount: 0,
    expectedMarginPercent: 0,
  });
});

test('NONE strategy with line items is INVALID_LINE_ITEM', () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const proposal = buildProposal({ strategy: 'NONE', lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  assert.ok(result.violations.some((v) => v.rule === 'INVALID_LINE_ITEM'));
});

test('a non-NONE strategy with no line items is INVALID_LINE_ITEM', () => {
  const input = buildDecisionInput([]);
  const proposal = buildProposal({ strategy: 'DIRECT', lineItems: [] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  assert.ok(result.violations.some((v) => v.rule === 'INVALID_LINE_ITEM'));
});

// --- Agent trust boundary -------------------------------------------------------

test('trust boundary: agentEstimate never affects calculated economics or pass/fail', () => {
  const product = buildProduct({ price: 1000000, cost: 800000 });
  const input = buildDecisionInput([product], { minMarginPercentage: 20 });

  const honestEstimate = buildProposal({
    lineItems: [lineItem(product)],
    agentEstimate: { expectedRevenue: 1000000, expectedMarginAmount: 200000, expectedMarginPercent: 20 },
  });
  const wildlyWrongEstimate = buildProposal({
    lineItems: [lineItem(product)],
    agentEstimate: { expectedRevenue: 99, expectedMarginAmount: 99999999, expectedMarginPercent: 9999 },
  });

  const resultHonest = validateCommercialDecision(input, honestEstimate);
  const resultWrong = validateCommercialDecision(input, wildlyWrongEstimate);

  assert.deepStrictEqual(resultHonest.calculated, resultWrong.calculated);
  assert.strictEqual(resultHonest.passed, resultWrong.passed);
});

test('trust boundary: an agent-supplied price/cost on a line item is ignored — backend Product data always wins', () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product]);

  // AgentProposalLineItem has no price/cost fields — this simulates a caller
  // that (mistakenly or maliciously) attaches extra fields anyway.
  const tamperedLineItem = {
    productId: product.productId,
    quantity: 1,
    unitPrice: 1,
    unitCost: 1,
  } as unknown as AgentProposalLineItem;
  const proposal = buildProposal({ lineItems: [tamperedLineItem] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.calculated.originalAmount, 100000);
  assert.strictEqual(result.calculated.expectedMarginAmount, 50000);
});

// --- Monetary precision ----------------------------------------------------------

test('precision: discountAmount + finalAmount always reconstructs originalAmount exactly (integer accounting)', () => {
  const product = buildProduct({ price: 999999, cost: 1 });
  const input = buildDecisionInput([product, buildProduct({ price: 999999, cost: 1 })], { maxDiscountPercentage: 100 });
  const products = input.products;
  const proposal = buildProposal({
    strategy: 'BUNDLE',
    lineItems: products.map((p) => lineItem(p, 3)),
    proposedDiscountPercentage: 7,
  });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.calculated.discountAmount + result.calculated.finalAmount, result.calculated.originalAmount);
  assert.ok(Number.isInteger(result.calculated.originalAmount));
  assert.ok(Number.isInteger(result.calculated.discountAmount));
  assert.ok(Number.isInteger(result.calculated.finalAmount));
});

test('precision: a discount percentage producing a repeating decimal rounds cleanly, not to raw floating-point noise', () => {
  // 100 * 1/3 = 33.333...; verifies rounding is applied consistently rather
  // than leaking a raw JS float like 33.33333333333333.
  const product = buildProduct({ price: 300, cost: 100 });
  const input = buildDecisionInput([product], { maxDiscountPercentage: 100, minMarginPercentage: -1000 });
  const proposal = buildProposal({ lineItems: [lineItem(product)], proposedDiscountPercentage: 100 / 3 });

  const result = validateCommercialDecision(input, proposal);

  // discountAmount = round(300 * (100/3) / 100) = round(100) = 100
  assert.strictEqual(result.calculated.discountAmount, 100);
  assert.strictEqual(result.calculated.finalAmount, 200);
  assert.strictEqual(result.calculated.discountPercentage, roundTo6(100 / 3));
});

test('precision: margin percentage division rounds to a fixed precision instead of a raw repeating float', () => {
  const product = buildProduct({ price: 3, cost: 1 }); // finalAmount 3, margin 2 -> 66.6666...%
  const input = buildDecisionInput([product], { minMarginPercentage: -1000 });
  const proposal = buildProposal({ lineItems: [lineItem(product)] });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.calculated.expectedMarginAmount, 2);
  assert.strictEqual(result.calculated.expectedMarginPercent, roundTo6((2 / 3) * 100));
});

function roundTo6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

// --- Multiple violations ---------------------------------------------------------

test('multiple violations: a proposal failing several rules reports all of them, not just the first', () => {
  const product = buildProduct({ price: 1000000, cost: 950000 }); // 5% margin
  const input = buildDecisionInput([product], {
    allowedStrategies: ['DIRECT'],
    maxDiscountPercentage: 5,
    minMarginPercentage: 20,
    maxOfferAmount: 100,
    maxTransactionValue: 100,
  });
  const proposal = buildProposal({
    strategy: 'DISCOUNT',
    lineItems: [lineItem(product)],
    proposedDiscountPercentage: 50,
  });

  const result = validateCommercialDecision(input, proposal);

  assert.strictEqual(result.passed, false);
  const rules = result.violations.map((v) => v.rule).sort();
  assert.deepStrictEqual(rules, [
    'MAX_DISCOUNT_PERCENTAGE',
    'MAX_OFFER_AMOUNT',
    'MAX_TRANSACTION_VALUE',
    'MIN_MARGIN_PERCENTAGE',
    'STRATEGY_NOT_ALLOWED',
  ]);
});

// --- Determinism -------------------------------------------------------------------

test('determinism: the same input and proposal always produce the same violations and calculated economics', () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const proposal = buildProposal({ lineItems: [lineItem(product)], proposedDiscountPercentage: 3 });

  const first = validateCommercialDecision(input, proposal);
  const second = validateCommercialDecision(input, proposal);

  assert.deepStrictEqual(first.violations, second.violations);
  assert.deepStrictEqual(first.calculated, second.calculated);
  assert.strictEqual(first.passed, second.passed);
});
