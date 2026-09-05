import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { buildAgentDecisionContext } from './agent-context-builder.service';
import { generateCommercialCandidates } from './candidate-generator.service';
import type { DecisionInput, DecisionPolicy, DecisionProduct } from '../types/decision-contract.types';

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
    name: 'Premium Wireless Headphones',
    category: 'Audio',
    attributes: { color: 'black' },
    price: 499900,
    cost: 349900,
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
    merchant: { businessObjective: 'BALANCED', currency: 'INR' },
    policy: buildPolicy(),
    requestedItems: products.map((p) => ({ productId: p.productId, quantity: 1 })),
    products,
    ...overrides,
  };
}

test('agent context builder: strips backend-only correlation ids', () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const candidates = generateCommercialCandidates(input);

  const context = buildAgentDecisionContext(input, candidates);

  const serialized = JSON.stringify(context);
  assert.ok(!serialized.includes(input.merchantId.toString()), 'merchantId leaked into agent context');
  assert.ok(!serialized.includes(input.policy.policyId.toString()), 'policy.policyId leaked into agent context');
  assert.ok(!('policyId' in context.policy), 'policy.policyId key present on agent context');
});

test('agent context builder: strips raw cost and raw relationship edges from products', () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput({ requestedItems: [{ productId: main.productId, quantity: 1 }] }, [
    main,
    accessory,
  ]);
  const candidates = generateCommercialCandidates(input);

  const context = buildAgentDecisionContext(input, candidates);

  for (const product of context.products) {
    assert.ok(!('cost' in product), 'raw cost leaked into agent context product');
    assert.ok(!('complementaryProducts' in product), 'raw complementaryProducts leaked into agent context product');
    assert.ok(!('substituteProducts' in product), 'raw substituteProducts leaked into agent context product');
  }
});

test('agent context builder: strips customerId but keeps reasoning-relevant customer fields', () => {
  const product = buildProduct();
  const customerId = new Types.ObjectId();
  const input = buildDecisionInput(
    {
      customer: {
        customerId,
        displayName: 'Aisha',
        isRepeatCustomer: true,
        stats: { totalOrders: 4, totalSpend: 120000 },
      },
    },
    [product],
  );
  const candidates = generateCommercialCandidates(input);

  const context = buildAgentDecisionContext(input, candidates);

  assert.ok(!JSON.stringify(context).includes(customerId.toString()), 'customerId leaked into agent context');
  assert.ok(!context.customer || !('customerId' in context.customer), 'customerId key present on agent context');
  assert.strictEqual(context.customer?.displayName, 'Aisha');
  assert.strictEqual(context.customer?.isRepeatCustomer, true);
  assert.strictEqual(context.customer?.stats?.totalOrders, 4);
});

test('agent context builder: computes currentMarginPercent and lowStock as derived signals', () => {
  const product = buildProduct({
    price: 200000,
    cost: 150000, // margin = 50000/200000 = 25%
    inventory: { quantity: 3, trackInventory: true, lowStockThreshold: 10 },
  });
  const input = buildDecisionInput({}, [product]);
  const candidates = generateCommercialCandidates(input);

  const context = buildAgentDecisionContext(input, candidates);

  assert.strictEqual(context.products[0].currentMarginPercent, 25);
  assert.strictEqual(context.products[0].lowStock, true);
});

test('agent context builder: lowStock is false when not tracking inventory, regardless of quantity', () => {
  const product = buildProduct({ inventory: { quantity: 0, trackInventory: false } });
  const input = buildDecisionInput({}, [product]);
  const candidates = generateCommercialCandidates(input);

  const context = buildAgentDecisionContext(input, candidates);

  assert.strictEqual(context.products[0].lowStock, false);
});

test('agent context builder: productId fields are plain strings, not ObjectId instances', () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const candidates = generateCommercialCandidates(input);

  const context = buildAgentDecisionContext(input, candidates);

  assert.strictEqual(typeof context.products[0].productId, 'string');
  assert.strictEqual(typeof context.requestedItems[0].productId, 'string');
  assert.strictEqual(context.products[0].productId, product.productId.toString());
});

test('agent context builder: recentPurchaseHistory resolves ids present in DecisionInput.products and drops the rest', () => {
  const known = buildProduct({ name: 'Known Product' });
  const unknownId = new Types.ObjectId(); // never appears in DecisionInput.products
  const input = buildDecisionInput(
    {
      requestedItems: [{ productId: known.productId, quantity: 1 }],
      customer: {
        customerId: new Types.ObjectId(),
        isRepeatCustomer: true,
        recentPurchaseHistory: [known.productId, unknownId],
      },
    },
    [known],
  );
  const candidates = generateCommercialCandidates(input);

  const context = buildAgentDecisionContext(input, candidates);

  assert.deepStrictEqual(context.customer?.recentPurchaseHistory, [
    { productId: known.productId.toString(), name: 'Known Product', category: 'Audio' },
  ]);
});

test('agent context builder: candidates are carried through with resolved reasons', () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput({ requestedItems: [{ productId: main.productId, quantity: 1 }] }, [
    main,
    accessory,
  ]);
  const candidates = generateCommercialCandidates(input);

  const context = buildAgentDecisionContext(input, candidates);

  const crossSell = context.candidates.find((c) => c.strategy === 'CROSS_SELL');
  assert.ok(crossSell);
  assert.deepStrictEqual(crossSell?.lineItems, [
    { productId: main.productId.toString(), quantity: 1 },
    { productId: accessory.productId.toString(), quantity: 1 },
  ]);
  assert.strictEqual(crossSell?.reason, 'Case is a complementary product for Headphones.');
});

test('agent context builder: does not mutate DecisionInput or the candidates array', () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput({ requestedItems: [{ productId: main.productId, quantity: 1 }] }, [
    main,
    accessory,
  ]);
  const candidates = generateCommercialCandidates(input);

  const inputSnapshot = JSON.parse(JSON.stringify(input));
  const candidatesSnapshot = JSON.parse(JSON.stringify(candidates));

  buildAgentDecisionContext(input, candidates);

  assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), inputSnapshot);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(candidates)), candidatesSnapshot);
});
