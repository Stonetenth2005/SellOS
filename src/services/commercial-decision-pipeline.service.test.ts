import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { runCommercialDecisionPipeline as RunPipelineFn } from './commercial-decision-pipeline.service';
import type { Offer as OfferModel } from '../models/offer.model';
import type { LlmCompletionRequest, LlmCompletionResult, LlmProvider } from '../types/llm-provider.types';
import type { DecisionInput, DecisionPolicy, DecisionProduct } from '../types/decision-contract.types';

let runCommercialDecisionPipeline: typeof RunPipelineFn;
let Offer: typeof OfferModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('commercial-decision-pipeline');

  ({ runCommercialDecisionPipeline } = await import('./commercial-decision-pipeline.service.js'));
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
    price: 499900,
    cost: 349900,
    isActive: true,
    inventory: { quantity: 40, trackInventory: true, lowStockThreshold: 10 },
    complementaryProducts: [],
    substituteProducts: [],
    ...overrides,
  };
}

function buildDecisionInput(
  products: DecisionProduct[],
  overrides: { policy?: Partial<DecisionPolicy>; requestedItems?: DecisionInput['requestedItems'] } = {},
): DecisionInput {
  return {
    merchantId: new Types.ObjectId(),
    merchant: { businessObjective: 'BALANCED', currency: 'INR' },
    policy: buildPolicy(overrides.policy),
    requestedItems: overrides.requestedItems ?? products.map((p) => ({ productId: p.productId, quantity: 1 })),
    products,
  };
}

class FixedProvider implements LlmProvider {
  constructor(private readonly raw: string) {}
  async complete(_request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    return { raw: this.raw };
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

function directProposalJson(product: DecisionProduct, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    strategy: 'DIRECT',
    lineItems: [{ productId: product.productId.toString(), quantity: 1 }],
    explanation: 'Direct purchase.',
    ...overrides,
  });
}

// --- 1. Valid grounded proposal -> validated Offer persisted ----------------

test('1. a valid grounded proposal is validated and persisted as an Offer', async () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product]);
  const provider = new FixedProvider(directProposalJson(product));

  const outcome = await runCommercialDecisionPipeline(input, provider);

  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind !== 'OFFER_CREATED') return;
  assert.strictEqual(outcome.offer.originalAmount, 100000);
  const stored = await Offer.findById(outcome.offer._id);
  assert.ok(stored);
  assert.strictEqual(stored?.status, 'VALIDATED');
});

// --- 2. Valid candidate but invalid quantity -> Validator rejects -----------

test('2. an in-stock product but a quantity exceeding inventory fails validation, no Offer', async () => {
  const product = buildProduct({ inventory: { quantity: 2, trackInventory: true, lowStockThreshold: 1 } });
  const input = buildDecisionInput([product]);
  const provider = new FixedProvider(directProposalJson(product, { lineItems: [{ productId: product.productId.toString(), quantity: 99 }] }));

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  const outcome = await runCommercialDecisionPipeline(input, provider);
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(outcome.kind, 'VALIDATION_FAILED');
  if (outcome.kind !== 'VALIDATION_FAILED') return;
  assert.ok(outcome.validation.violations.some((v) => v.rule === 'INSUFFICIENT_INVENTORY'));
  assert.strictEqual(countAfter, countBefore);
});

// --- 3. Valid candidate but excessive discount -> Validator rejects --------

test('3. a discount exceeding the merchant policy maximum fails validation, no Offer', async () => {
  const product = buildProduct({ price: 1000000, cost: 700000 });
  const input = buildDecisionInput([product], { policy: { maxDiscountPercentage: 5 } });
  const provider = new FixedProvider(directProposalJson(product, { proposedDiscountPercentage: 50 }));

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  const outcome = await runCommercialDecisionPipeline(input, provider);
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(outcome.kind, 'VALIDATION_FAILED');
  if (outcome.kind !== 'VALIDATION_FAILED') return;
  assert.ok(outcome.validation.violations.some((v) => v.rule === 'MAX_DISCOUNT_PERCENTAGE'));
  assert.strictEqual(countAfter, countBefore);
});

// --- 4. Hallucinated product -> Matcher rejects -----------------------------

test('4. a hallucinated product id is rejected by the Candidate Matcher, no Offer', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const provider = new FixedProvider(
    JSON.stringify({
      strategy: 'DIRECT',
      lineItems: [{ productId: new Types.ObjectId().toString(), quantity: 1 }],
      explanation: 'Nonexistent product.',
    }),
  );

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  const outcome = await runCommercialDecisionPipeline(input, provider);
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(outcome.kind, 'UNGROUNDED');
  assert.strictEqual(countAfter, countBefore);
});

// --- 5. Valid strategy but wrong product set -> Matcher rejects ------------

test('5. a real strategy paired with an unrelated real product is rejected by the Candidate Matcher, no Offer', async () => {
  const caseAccessory = buildProduct({ name: 'Case' });
  const laptop = buildProduct({ name: 'Laptop' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [caseAccessory.productId] });
  const input = buildDecisionInput([main, caseAccessory, laptop], {
    requestedItems: [{ productId: main.productId, quantity: 1 }],
  });
  const provider = new FixedProvider(
    JSON.stringify({
      strategy: 'CROSS_SELL',
      lineItems: [
        { productId: main.productId.toString(), quantity: 1 },
        { productId: laptop.productId.toString(), quantity: 1 },
      ],
      explanation: 'Cross-sell with an unrelated laptop.',
    }),
  );

  const outcome = await runCommercialDecisionPipeline(input, provider);

  assert.strictEqual(outcome.kind, 'UNGROUNDED');
});

// --- 6. Provider timeout -> no Offer ----------------------------------------

test('6. a provider that exceeds the timeout produces no Offer', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const provider = new SlowProvider(directProposalJson(product), 200);

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  const outcome = await runCommercialDecisionPipeline(input, provider, { timeoutMs: 20 });
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(outcome.kind, 'PROVIDER_ERROR');
  assert.strictEqual(countAfter, countBefore);
});

// --- 7. Malformed model output -> no Offer ----------------------------------

test('7. malformed model output produces no Offer', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const provider = new FixedProvider('this is not JSON');

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  const outcome = await runCommercialDecisionPipeline(input, provider);
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(outcome.kind, 'MALFORMED');
  assert.strictEqual(countAfter, countBefore);
});

// --- 8. NONE -> no Offer -----------------------------------------------------

test('8. a NONE proposal produces no Offer, reported as an intentional no-recommendation', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const provider = new FixedProvider(JSON.stringify({ strategy: 'NONE', lineItems: [], explanation: 'Nothing fits.' }));

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  const outcome = await runCommercialDecisionPipeline(input, provider);
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(outcome.kind, 'NO_RECOMMENDATION');
  assert.strictEqual(countAfter, countBefore);
});

// --- 9. Agent-supplied economics cannot alter the persisted Offer ----------

test('9. agent-supplied economic values never influence the persisted Offer', async () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product]);
  const provider = new FixedProvider(
    directProposalJson(product, {
      unitPrice: 1,
      finalAmount: 1,
      policyPassed: true,
      agentEstimate: { expectedMarginAmount: 999999999, expectedMarginPercent: 99 },
    }),
  );

  const outcome = await runCommercialDecisionPipeline(input, provider);

  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind !== 'OFFER_CREATED') return;
  assert.strictEqual(outcome.offer.originalAmount, 100000);
  assert.strictEqual(outcome.offer.finalAmount, 100000);
  assert.strictEqual(outcome.offer.expectedMarginAmount, 50000);
});

// --- 10. Product changes after Offer creation don't alter the snapshot -----

test('10. changing the Product after Offer creation does not change the already-persisted Offer', async () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product]);
  const provider = new FixedProvider(directProposalJson(product));

  const outcome = await runCommercialDecisionPipeline(input, provider);
  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind !== 'OFFER_CREATED') return;
  const offerId = outcome.offer._id;

  // Simulate the Product's price changing later and running a second,
  // unrelated pipeline against the new price.
  const changedProduct = buildProduct({ productId: product.productId, price: 999999, cost: 1 });
  const laterInput = buildDecisionInput([changedProduct]);
  await runCommercialDecisionPipeline(laterInput, new FixedProvider(directProposalJson(changedProduct)));

  const stored = await Offer.findById(offerId);
  assert.strictEqual(stored?.originalAmount, 100000);
  assert.strictEqual(stored?.lineItems[0].unitPrice, 100000);
});

// --- 11. Multiple valid candidates -> selected candidate alone determines ---

test('11. among multiple valid CROSS_SELL candidates, only the one the agent selected determines the Offer', async () => {
  const caseAccessory = buildProduct({ name: 'Case', price: 10000, cost: 4000 });
  const adapter = buildProduct({ name: 'Adapter', price: 20000, cost: 8000 });
  const main = buildProduct({
    name: 'Headphones',
    price: 100000,
    cost: 50000,
    complementaryProducts: [caseAccessory.productId, adapter.productId],
  });
  const input = buildDecisionInput([main, caseAccessory, adapter], {
    requestedItems: [{ productId: main.productId, quantity: 1 }],
  });
  const provider = new FixedProvider(
    JSON.stringify({
      strategy: 'CROSS_SELL',
      lineItems: [
        { productId: main.productId.toString(), quantity: 1 },
        { productId: adapter.productId.toString(), quantity: 1 }, // selects the adapter, not the case
      ],
      explanation: 'Adapter pairs well.',
    }),
  );

  const outcome = await runCommercialDecisionPipeline(input, provider);

  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind !== 'OFFER_CREATED') return;
  assert.strictEqual(outcome.offer.lineItems.length, 2);
  const productIds = outcome.offer.lineItems.map((li) => li.productId.toString());
  assert.ok(productIds.includes(adapter.productId.toString()));
  assert.ok(!productIds.includes(caseAccessory.productId.toString()));
  assert.strictEqual(outcome.offer.originalAmount, 120000); // 100000 + 20000, never the case's 10000
});

// --- 12. Validator independently computes economics -------------------------

test('12. the Validator independently computes discountAmount rather than trusting any agent-stated figure', async () => {
  const product = buildProduct({ price: 1000000, cost: 700000 });
  const input = buildDecisionInput([product], { policy: { maxDiscountPercentage: 5, minMarginPercentage: 20 } });
  const provider = new FixedProvider(directProposalJson(product, { proposedDiscountPercentage: 5 }));

  const outcome = await runCommercialDecisionPipeline(input, provider);

  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind !== 'OFFER_CREATED') return;
  assert.strictEqual(outcome.offer.discountAmount, 50000); // 5% of 1,000,000 — backend arithmetic, not agent-stated
  assert.strictEqual(outcome.offer.finalAmount, 950000);
});

// --- 13. Changed quantity reaches validation; inventory/policy still apply -

test('13a. an agent-chosen quantity different from the candidate default is honored when within limits', async () => {
  const product = buildProduct({ price: 10000, cost: 4000, inventory: { quantity: 40, trackInventory: true } });
  const input = buildDecisionInput([product]);
  const provider = new FixedProvider(directProposalJson(product, { lineItems: [{ productId: product.productId.toString(), quantity: 5 }] }));

  const outcome = await runCommercialDecisionPipeline(input, provider);

  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind !== 'OFFER_CREATED') return;
  assert.strictEqual(outcome.offer.lineItems[0].quantity, 5);
  assert.strictEqual(outcome.offer.originalAmount, 50000);
});

test('13b. an agent-chosen quantity that exceeds inventory is grounded but still fails validation', async () => {
  const product = buildProduct({ inventory: { quantity: 3, trackInventory: true } });
  const input = buildDecisionInput([product]);
  const provider = new FixedProvider(directProposalJson(product, { lineItems: [{ productId: product.productId.toString(), quantity: 10 }] }));

  const outcome = await runCommercialDecisionPipeline(input, provider);

  assert.strictEqual(outcome.kind, 'VALIDATION_FAILED');
  if (outcome.kind !== 'VALIDATION_FAILED') return;
  assert.ok(outcome.validation.violations.some((v) => v.rule === 'INSUFFICIENT_INVENTORY'));
});

// --- 14. Grounded DISCOUNT proposal, Validator remains authoritative -------

test('14. a grounded DISCOUNT proposal within policy limits is validated and persisted with backend-computed economics', async () => {
  const product = buildProduct({ price: 1000000, cost: 700000 });
  const input = buildDecisionInput([product], { policy: { maxDiscountPercentage: 10, minMarginPercentage: 20 } });
  const provider = new FixedProvider(directProposalJson(product, { strategy: 'DISCOUNT', proposedDiscountPercentage: 8 }));

  const outcome = await runCommercialDecisionPipeline(input, provider);

  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind !== 'OFFER_CREATED') return;
  assert.strictEqual(outcome.offer.strategy, 'DISCOUNT');
  assert.strictEqual(outcome.offer.discountAmount, 80000); // 8% of 1,000,000
});

// --- No mutation --------------------------------------------------------------

test('the complete pipeline does not mutate DecisionInput', async () => {
  const caseAccessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [caseAccessory.productId] });
  const input = buildDecisionInput([main, caseAccessory], {
    requestedItems: [{ productId: main.productId, quantity: 1 }],
  });
  const provider = new FixedProvider(
    JSON.stringify({
      strategy: 'CROSS_SELL',
      lineItems: [
        { productId: main.productId.toString(), quantity: 1 },
        { productId: caseAccessory.productId.toString(), quantity: 1 },
      ],
      explanation: 'Case pairs well.',
    }),
  );

  const inputSnapshot = JSON.parse(JSON.stringify(input));

  await runCommercialDecisionPipeline(input, provider);

  assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), inputSnapshot);
});
