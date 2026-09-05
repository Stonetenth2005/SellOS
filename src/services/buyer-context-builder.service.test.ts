import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { buildBuyerNegotiationContext } from './buyer-context-builder.service';
import { generateCommercialCandidates } from './candidate-generator.service';
import type { DecisionInput, DecisionPolicy, DecisionProduct } from '../types/decision-contract.types';
import type { BuyerIntent } from '../types/negotiation.types';

function buildPolicy(overrides: Partial<DecisionPolicy> = {}): DecisionPolicy {
  return {
    policyId: new Types.ObjectId(),
    maxDiscountPercentage: 5,
    minMarginPercentage: 20,
    maxBundleSize: 3,
    maxOfferAmount: 5000000,
    maxTransactionValue: 10000000,
    allowedStrategies: ['DIRECT', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT', 'NONE'],
    requiresCustomerApproval: true,
    ...overrides,
  };
}

function buildProduct(overrides: Partial<DecisionProduct> = {}): DecisionProduct {
  return {
    productId: new Types.ObjectId(),
    name: 'Headphones',
    category: 'Audio',
    attributes: { color: 'black' },
    price: 100000,
    cost: 50000,
    isActive: true,
    inventory: { quantity: 40, trackInventory: true, lowStockThreshold: 10 },
    complementaryProducts: [],
    substituteProducts: [],
    ...overrides,
  };
}

function buildDecisionInput(overrides: Partial<DecisionInput> = {}, products: DecisionProduct[]): DecisionInput {
  return {
    merchantId: new Types.ObjectId(),
    merchant: { businessObjective: 'MAXIMIZE_MARGIN', currency: 'INR' },
    policy: buildPolicy(),
    requestedItems: products.map((p) => ({ productId: p.productId, quantity: 1 })),
    products,
    ...overrides,
  };
}

test('includes customer-facing product fields and the buyer\'s own budget', () => {
  const product = buildProduct({ price: 499900 });
  const input = buildDecisionInput({}, [product]);
  const candidates = generateCommercialCandidates(input);
  const buyerIntent: BuyerIntent = { maxTotalAmount: 600000 };

  const context = buildBuyerNegotiationContext(input, candidates, buyerIntent);

  assert.strictEqual(context.products[0].price, 499900);
  assert.strictEqual(context.products[0].name, 'Headphones');
  assert.strictEqual(context.maxTotalAmount, 600000);
  assert.strictEqual(context.merchant.currency, 'INR');
});

test('strips cost, margin, policy, and discountCeilingPercentage — merchant-private economics', () => {
  const product = buildProduct({ price: 100000, cost: 40000 });
  const input = buildDecisionInput({ policy: buildPolicy({ maxDiscountPercentage: 5 }) }, [product]);
  const candidates = generateCommercialCandidates(input);
  const buyerIntent: BuyerIntent = { maxTotalAmount: 200000 };

  const context = buildBuyerNegotiationContext(input, candidates, buyerIntent);
  const serialized = JSON.stringify(context);

  assert.ok(!('cost' in context.products[0]), 'raw cost leaked into buyer context product');
  assert.ok(!('currentMarginPercent' in context.products[0]), 'margin signal leaked into buyer context product');
  assert.ok(!('policy' in context), 'merchant policy leaked into buyer context');
  assert.ok(!serialized.includes('maxDiscountPercentage'), 'policy value leaked into buyer context');
  for (const candidate of context.candidates) {
    assert.ok(!('discountCeilingPercentage' in candidate), 'discount ceiling leaked into buyer candidate');
  }
});

test('a DISCOUNT candidate\'s ceiling is specifically excluded even though the candidate is present', () => {
  const product = buildProduct();
  const input = buildDecisionInput({ policy: buildPolicy({ maxDiscountPercentage: 7 }) }, [product]);
  const candidates = generateCommercialCandidates(input);
  assert.ok(candidates.some((c) => c.strategy === 'DISCOUNT' && c.discountCeilingPercentage === 7));

  const context = buildBuyerNegotiationContext(input, candidates, { maxTotalAmount: 200000 });

  const discountCandidate = context.candidates.find((c) => c.strategy === 'DISCOUNT');
  assert.ok(discountCandidate);
  assert.ok(!('discountCeilingPercentage' in discountCandidate!));
  assert.ok(!JSON.stringify(context).includes('"discountCeilingPercentage"'));
});

test('productId fields are plain strings, not ObjectId instances', () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const candidates = generateCommercialCandidates(input);

  const context = buildBuyerNegotiationContext(input, candidates, { maxTotalAmount: 200000 });

  assert.strictEqual(typeof context.products[0].productId, 'string');
  assert.strictEqual(context.products[0].productId, product.productId.toString());
  assert.strictEqual(typeof context.requestedItems[0].productId, 'string');
});

test('does not mutate DecisionInput or the candidates array', () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput({ requestedItems: [{ productId: main.productId, quantity: 1 }] }, [main, accessory]);
  const candidates = generateCommercialCandidates(input);
  const inputSnapshot = JSON.parse(JSON.stringify(input));
  const candidatesSnapshot = JSON.parse(JSON.stringify(candidates));

  buildBuyerNegotiationContext(input, candidates, { maxTotalAmount: 200000 });

  assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), inputSnapshot);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(candidates)), candidatesSnapshot);
});
