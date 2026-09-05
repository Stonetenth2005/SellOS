import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { runNegotiatedCommercialDecisionPipeline as RunFn } from './negotiated-decision-pipeline.service';
import type { LlmCompletionRequest, LlmCompletionResult, LlmProvider } from '../types/llm-provider.types';
import type { DecisionInput, DecisionPolicy, DecisionProduct } from '../types/decision-contract.types';
import type { Offer as OfferModel } from '../models/offer.model';

let runNegotiatedCommercialDecisionPipeline: typeof RunFn;
let Offer: typeof OfferModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('negotiated-decision-pipeline');

  ({ runNegotiatedCommercialDecisionPipeline } = await import('./negotiated-decision-pipeline.service.js'));
  ({ Offer } = await import('../models/offer.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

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
    merchant: { businessObjective: 'BALANCED', currency: 'INR' },
    policy: buildPolicy(),
    requestedItems: products.map((p) => ({ productId: p.productId, quantity: 1 })),
    products,
    ...overrides,
  };
}

class ScriptedProvider implements LlmProvider {
  private callIndex = 0;
  constructor(private readonly responses: string[]) {}
  async complete(_request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    const raw = this.responses[this.callIndex];
    this.callIndex += 1;
    if (raw === undefined) throw new Error('ScriptedProvider ran out of scripted responses');
    return { raw };
  }
}

function proposeJson(strategy: string, productIds: string[], overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    action: 'PROPOSE',
    message: `Proposing ${strategy}`,
    proposal: { strategy, lineItems: productIds.map((productId) => ({ productId, quantity: 1 })), explanation: `${strategy} offer`, ...overrides },
  });
}

const acceptJson = JSON.stringify({ action: 'ACCEPT', message: 'Deal.' });

// --- Successful negotiated Offer ----------------------------------------------

test('1. AGREED + valid + within budget -> OFFER_CREATED, persisted', async () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput({}, [product]);
  const productId = product.productId.toString();

  const merchantProvider = new ScriptedProvider([proposeJson('DIRECT', [productId])]);
  const buyerProvider = new ScriptedProvider([acceptJson]);

  const outcome = await runNegotiatedCommercialDecisionPipeline(
    input,
    { maxTotalAmount: 100000 },
    buyerProvider,
    merchantProvider,
  );

  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind !== 'OFFER_CREATED') return;
  assert.strictEqual(outcome.offer.originalAmount, 100000);
  assert.strictEqual(outcome.transcript.length, 2);

  const stored = await Offer.findById(outcome.offer._id);
  assert.ok(stored);
  assert.strictEqual(stored?.status, 'VALIDATED');
});

// --- Validator rejection --------------------------------------------------

test('2. AGREED but policy validation fails -> VALIDATION_FAILED, no Offer', async () => {
  const product = buildProduct({ price: 1000000, cost: 700000 });
  const input = buildDecisionInput({ policy: buildPolicy({ maxDiscountPercentage: 5 }) }, [product]);
  const productId = product.productId.toString();

  const merchantProvider = new ScriptedProvider([proposeJson('DIRECT', [productId], { proposedDiscountPercentage: 50 })]);
  const buyerProvider = new ScriptedProvider([acceptJson]);

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  const outcome = await runNegotiatedCommercialDecisionPipeline(
    input,
    { maxTotalAmount: 10000000 },
    buyerProvider,
    merchantProvider,
  );
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(outcome.kind, 'VALIDATION_FAILED');
  if (outcome.kind !== 'VALIDATION_FAILED') return;
  assert.ok(outcome.validation.violations.some((v) => v.rule === 'MAX_DISCOUNT_PERCENTAGE'));
  assert.strictEqual(countAfter, countBefore);
});

// --- Budget exceeded -------------------------------------------------------

test('3. AGREED and policy-valid, but exceeds buyer budget -> BUDGET_EXCEEDED, no Offer', async () => {
  const product = buildProduct({ price: 1000000, cost: 500000 });
  const input = buildDecisionInput({}, [product]);
  const productId = product.productId.toString();

  const merchantProvider = new ScriptedProvider([proposeJson('DIRECT', [productId])]);
  const buyerProvider = new ScriptedProvider([acceptJson]);

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  const outcome = await runNegotiatedCommercialDecisionPipeline(
    input,
    { maxTotalAmount: 500000 }, // less than the 1,000,000 final amount
    buyerProvider,
    merchantProvider,
  );
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(outcome.kind, 'BUDGET_EXCEEDED');
  if (outcome.kind !== 'BUDGET_EXCEEDED') return;
  assert.strictEqual(outcome.validation.calculated.finalAmount, 1000000);
  assert.strictEqual(countAfter, countBefore);
});

// --- Agent estimates never become trusted economics --------------------------

test('4. the agent\'s own estimate never influences the persisted Offer\'s economics', async () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput({}, [product]);
  const productId = product.productId.toString();

  const merchantProvider = new ScriptedProvider([
    proposeJson('DIRECT', [productId], {
      agentEstimate: { expectedMarginAmount: 999999999, expectedMarginPercent: 99 },
    }),
  ]);
  const buyerProvider = new ScriptedProvider([acceptJson]);

  const outcome = await runNegotiatedCommercialDecisionPipeline(
    input,
    { maxTotalAmount: 100000 },
    buyerProvider,
    merchantProvider,
  );

  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind !== 'OFFER_CREATED') return;
  assert.strictEqual(outcome.offer.expectedMarginAmount, 50000); // backend-computed, not the agent's 999999999
});

// --- No persistence before final Offer ----------------------------------------

test('5. NO_AGREEMENT/UNGROUNDED/MALFORMED/PROVIDER_ERROR/NEGOTIATION_TIMEOUT never persist an Offer', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const productId = product.productId.toString();
  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });

  const walkAway = JSON.stringify({ action: 'WALK_AWAY', message: 'no' });
  const noAgreement = await runNegotiatedCommercialDecisionPipeline(
    input,
    { maxTotalAmount: 10000000 },
    new ScriptedProvider([walkAway]),
    new ScriptedProvider([proposeJson('DIRECT', [productId])]),
  );
  assert.strictEqual(noAgreement.kind, 'NO_AGREEMENT');

  const ungrounded = await runNegotiatedCommercialDecisionPipeline(
    input,
    { maxTotalAmount: 10000000 },
    new ScriptedProvider([]),
    new ScriptedProvider([proposeJson('DIRECT', [new Types.ObjectId().toString()])]),
  );
  assert.strictEqual(ungrounded.kind, 'UNGROUNDED');

  const malformed = await runNegotiatedCommercialDecisionPipeline(
    input,
    { maxTotalAmount: 10000000 },
    new ScriptedProvider([]),
    new ScriptedProvider(['not json']),
  );
  assert.strictEqual(malformed.kind, 'MALFORMED');

  const timeout = await runNegotiatedCommercialDecisionPipeline(
    input,
    { maxTotalAmount: 10000000 },
    new ScriptedProvider([]),
    new ScriptedProvider([proposeJson('DIRECT', [productId])]),
    { totalTimeoutMs: 0 },
  );
  assert.strictEqual(timeout.kind, 'NEGOTIATION_TIMEOUT');

  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });
  assert.strictEqual(countAfter, countBefore);
});
