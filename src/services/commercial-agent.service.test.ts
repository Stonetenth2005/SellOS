import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { proposeCommercialDecision } from './commercial-agent.service';
import type { LlmCompletionRequest, LlmCompletionResult, LlmProvider } from '../types/llm-provider.types';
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
    name: 'Headphones',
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

class FixedProvider implements LlmProvider {
  constructor(private readonly raw: string) {}
  async complete(_request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    return { raw: this.raw };
  }
}

class RejectingProvider implements LlmProvider {
  constructor(private readonly message: string) {}
  async complete(_request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    throw new Error(this.message);
  }
}

class SlowProvider implements LlmProvider {
  constructor(
    private readonly raw: string,
    private readonly delayMs: number,
  ) {}
  complete(_request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    return new Promise((resolve) => setTimeout(() => resolve({ raw: this.raw }), this.delayMs));
  }
}

test('commercial agent: a valid, grounded proposal resolves to kind PROPOSAL', async () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput({ requestedItems: [{ productId: main.productId, quantity: 1 }] }, [
    main,
    accessory,
  ]);

  const raw = JSON.stringify({
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId: main.productId.toString(), quantity: 1 },
      { productId: accessory.productId.toString(), quantity: 1 },
    ],
    explanation: 'Case pairs well with these headphones.',
  });

  const outcome = await proposeCommercialDecision(input, new FixedProvider(raw));

  assert.strictEqual(outcome.kind, 'PROPOSAL');
  if (outcome.kind !== 'PROPOSAL') return;
  assert.strictEqual(outcome.proposal.strategy, 'CROSS_SELL');
  assert.strictEqual(outcome.match.matched, true);
  assert.strictEqual(outcome.match.matchedCandidate?.strategy, 'CROSS_SELL');
});

test('commercial agent: NONE resolves to kind PROPOSAL as an intentional no-recommendation, not a failure', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const raw = JSON.stringify({ strategy: 'NONE', lineItems: [], explanation: 'No good option here.' });

  const outcome = await proposeCommercialDecision(input, new FixedProvider(raw));

  assert.strictEqual(outcome.kind, 'PROPOSAL');
  if (outcome.kind !== 'PROPOSAL') return;
  assert.strictEqual(outcome.proposal.strategy, 'NONE');
  assert.strictEqual(outcome.match.matched, true);
  assert.strictEqual(outcome.match.matchedCandidate, undefined);
});

test('commercial agent: malformed output resolves to kind MALFORMED, never reaching the matcher', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);

  const outcome = await proposeCommercialDecision(input, new FixedProvider('not json at all'));

  assert.strictEqual(outcome.kind, 'MALFORMED');
  if (outcome.kind !== 'MALFORMED') return;
  assert.ok(outcome.error.length > 0);
});

test('commercial agent: an ungrounded proposal (real strategy, unrelated product) resolves to kind UNGROUNDED', async () => {
  const caseAccessory = buildProduct({ name: 'Case' });
  const laptop = buildProduct({ name: 'Laptop' }); // not complementary to the headphones
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [caseAccessory.productId] });
  const input = buildDecisionInput({ requestedItems: [{ productId: main.productId, quantity: 1 }] }, [
    main,
    caseAccessory,
    laptop,
  ]);

  const raw = JSON.stringify({
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId: main.productId.toString(), quantity: 1 },
      { productId: laptop.productId.toString(), quantity: 1 },
    ],
    explanation: 'Bundle with a laptop.',
  });

  const outcome = await proposeCommercialDecision(input, new FixedProvider(raw));

  assert.strictEqual(outcome.kind, 'UNGROUNDED');
  if (outcome.kind !== 'UNGROUNDED') return;
  assert.strictEqual(outcome.match.matched, false);
  assert.strictEqual(outcome.match.reason, 'UNGROUNDED_PROPOSAL');
});

test('commercial agent: a hallucinated product id resolves to kind UNGROUNDED', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);

  const raw = JSON.stringify({
    strategy: 'DIRECT',
    lineItems: [{ productId: new Types.ObjectId().toString(), quantity: 1 }],
    explanation: 'Buy the requested item.',
  });

  const outcome = await proposeCommercialDecision(input, new FixedProvider(raw));

  assert.strictEqual(outcome.kind, 'UNGROUNDED');
});

test('commercial agent: a provider error resolves to kind PROVIDER_ERROR, never silently to NONE or any proposal', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);

  const outcome = await proposeCommercialDecision(input, new RejectingProvider('upstream 500'));

  assert.strictEqual(outcome.kind, 'PROVIDER_ERROR');
  if (outcome.kind !== 'PROVIDER_ERROR') return;
  assert.ok(outcome.error.includes('upstream 500'));
});

test('commercial agent: a provider that exceeds the timeout resolves to kind PROVIDER_ERROR, never silently to NONE', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const raw = JSON.stringify({ strategy: 'NONE', lineItems: [], explanation: 'irrelevant — too slow' });

  const outcome = await proposeCommercialDecision(input, new SlowProvider(raw, 200), { timeoutMs: 20 });

  assert.strictEqual(outcome.kind, 'PROVIDER_ERROR');
});

test('commercial agent: agent-supplied economic values never appear on the resulting proposal', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);

  const raw = JSON.stringify({
    strategy: 'DIRECT',
    lineItems: [{ productId: product.productId.toString(), quantity: 1 }],
    explanation: 'Direct purchase.',
    unitPrice: 1,
    finalAmount: 1,
    policyPassed: true,
  });

  const outcome = await proposeCommercialDecision(input, new FixedProvider(raw));

  assert.strictEqual(outcome.kind, 'PROPOSAL');
  if (outcome.kind !== 'PROPOSAL') return;
  const keys = Object.keys(outcome.proposal);
  assert.ok(!keys.includes('unitPrice'));
  assert.ok(!keys.includes('finalAmount'));
  assert.ok(!keys.includes('policyPassed'));
});

test('commercial agent: does not mutate the DecisionInput it is given', async () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput({ requestedItems: [{ productId: main.productId, quantity: 1 }] }, [
    main,
    accessory,
  ]);
  const raw = JSON.stringify({
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId: main.productId.toString(), quantity: 1 },
      { productId: accessory.productId.toString(), quantity: 1 },
    ],
    explanation: 'Case pairs well.',
  });

  const inputSnapshot = JSON.parse(JSON.stringify(input));

  await proposeCommercialDecision(input, new FixedProvider(raw));

  assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), inputSnapshot);
});
