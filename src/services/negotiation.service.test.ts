import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { negotiateCommercialDecision } from './negotiation.service';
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
  public receivedPrompts: LlmCompletionRequest[] = [];
  constructor(private readonly responses: string[]) {}
  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    this.receivedPrompts.push(request);
    const raw = this.responses[this.callIndex];
    this.callIndex += 1;
    if (raw === undefined) {
      throw new Error('ScriptedProvider ran out of scripted responses');
    }
    return { raw };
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

function proposeJson(strategy: string, productIds: string[], overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    action: 'PROPOSE',
    message: `Proposing ${strategy}`,
    proposal: {
      strategy,
      lineItems: productIds.map((productId) => ({ productId, quantity: 1 })),
      explanation: `${strategy} offer`,
      ...overrides,
    },
  });
}

const acceptJson = JSON.stringify({ action: 'ACCEPT', message: 'Deal.' });
const walkAwayJson = JSON.stringify({ action: 'WALK_AWAY', message: 'No deal.' });

// --- 1. Merchant opens, alternating turns, buyer counter, merchant counter, ACCEPT --

test('merchant opens; turns alternate; buyer counters; merchant counters; buyer accepts -> AGREED', async () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput({ requestedItems: [{ productId: main.productId, quantity: 1 }] }, [main, accessory]);
  const mainId = main.productId.toString();
  const accessoryId = accessory.productId.toString();

  const merchantProvider = new ScriptedProvider([
    proposeJson('DIRECT', [mainId]), // turn 0: merchant opens
    proposeJson('CROSS_SELL', [mainId, accessoryId], { proposedDiscountPercentage: 2 }), // turn 2: merchant counters
  ]);
  const buyerProvider = new ScriptedProvider([
    proposeJson('CROSS_SELL', [mainId, accessoryId]), // turn 1: buyer counters
    acceptJson, // turn 3: buyer accepts
  ]);

  const outcome = await negotiateCommercialDecision(input, { maxTotalAmount: 10000000 }, buyerProvider, merchantProvider);

  assert.strictEqual(outcome.kind, 'AGREED');
  if (outcome.kind !== 'AGREED') return;
  assert.strictEqual(outcome.proposal.strategy, 'CROSS_SELL');
  assert.strictEqual(outcome.proposal.proposedDiscountPercentage, 2);
  assert.strictEqual(outcome.match.matched, true);
  assert.strictEqual(outcome.transcript.length, 4);
  assert.deepStrictEqual(
    outcome.transcript.map((t) => t.actor),
    ['MERCHANT', 'BUYER', 'MERCHANT', 'BUYER'],
  );
  assert.deepStrictEqual(
    outcome.transcript.map((t) => t.action),
    ['PROPOSE', 'PROPOSE', 'PROPOSE', 'ACCEPT'],
  );
});

// --- 2. WALK_AWAY ------------------------------------------------------------

test('a WALK_AWAY by either side immediately ends the negotiation as NO_AGREEMENT', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const productId = product.productId.toString();

  const merchantProvider = new ScriptedProvider([proposeJson('DIRECT', [productId])]);
  const buyerProvider = new ScriptedProvider([walkAwayJson]);

  const outcome = await negotiateCommercialDecision(input, { maxTotalAmount: 10000000 }, buyerProvider, merchantProvider);

  assert.strictEqual(outcome.kind, 'NO_AGREEMENT');
  assert.strictEqual(outcome.transcript.length, 2);
});

// --- 3. Max-turn termination --------------------------------------------------

test('exhausting maxTurns with no ACCEPT ends as NO_AGREEMENT', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const productId = product.productId.toString();

  const merchantProvider = new ScriptedProvider([
    proposeJson('DIRECT', [productId]),
    proposeJson('DIRECT', [productId]),
  ]);
  const buyerProvider = new ScriptedProvider([proposeJson('DIRECT', [productId]), proposeJson('DIRECT', [productId])]);

  const outcome = await negotiateCommercialDecision(
    input,
    { maxTotalAmount: 10000000 },
    buyerProvider,
    merchantProvider,
    { maxTurns: 4 },
  );

  assert.strictEqual(outcome.kind, 'NO_AGREEMENT');
  assert.strictEqual(outcome.transcript.length, 4);
});

// --- 4. Per-turn timeout -------------------------------------------------------

test('a single turn exceeding perTurnTimeoutMs ends the negotiation as PROVIDER_ERROR', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const productId = product.productId.toString();

  const merchantProvider = new SlowProvider(proposeJson('DIRECT', [productId]), 300);
  const buyerProvider = new ScriptedProvider([]);

  const outcome = await negotiateCommercialDecision(
    input,
    { maxTotalAmount: 10000000 },
    buyerProvider,
    merchantProvider,
    { perTurnTimeoutMs: 20, totalTimeoutMs: 5000 },
  );

  assert.strictEqual(outcome.kind, 'PROVIDER_ERROR');
  assert.strictEqual(outcome.transcript.length, 0);
});

// --- 5. Total timeout ----------------------------------------------------------

test('an already-exhausted totalTimeoutMs ends the negotiation as NEGOTIATION_TIMEOUT before any provider call', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const productId = product.productId.toString();

  const merchantProvider = new ScriptedProvider([proposeJson('DIRECT', [productId])]);
  const buyerProvider = new ScriptedProvider([]);

  const outcome = await negotiateCommercialDecision(
    input,
    { maxTotalAmount: 10000000 },
    buyerProvider,
    merchantProvider,
    { totalTimeoutMs: 0 },
  );

  assert.strictEqual(outcome.kind, 'NEGOTIATION_TIMEOUT');
  assert.strictEqual(outcome.transcript.length, 0);
});

// --- 6. Malformed proposal -----------------------------------------------------

test('malformed opening merchant output ends the negotiation as MALFORMED', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);

  const merchantProvider = new ScriptedProvider(['this is not JSON at all']);
  const buyerProvider = new ScriptedProvider([]);

  const outcome = await negotiateCommercialDecision(input, { maxTotalAmount: 10000000 }, buyerProvider, merchantProvider);

  assert.strictEqual(outcome.kind, 'MALFORMED');
  assert.strictEqual(outcome.transcript.length, 0);
});

test('a merchant opening with ACCEPT/WALK_AWAY (nothing to accept yet) is MALFORMED', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);

  const merchantProvider = new ScriptedProvider([acceptJson]);
  const buyerProvider = new ScriptedProvider([]);

  const outcome = await negotiateCommercialDecision(input, { maxTotalAmount: 10000000 }, buyerProvider, merchantProvider);

  assert.strictEqual(outcome.kind, 'MALFORMED');
});

// --- 7. Ungrounded proposals, from either side --------------------------------

test('an ungrounded MERCHANT proposal ends the negotiation as UNGROUNDED, bargaining does not continue', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const hallucinatedId = new Types.ObjectId().toString();

  const merchantProvider = new ScriptedProvider([proposeJson('DIRECT', [hallucinatedId])]);
  const buyerProvider = new ScriptedProvider([]);

  const outcome = await negotiateCommercialDecision(input, { maxTotalAmount: 10000000 }, buyerProvider, merchantProvider);

  assert.strictEqual(outcome.kind, 'UNGROUNDED');
  assert.strictEqual(outcome.transcript.length, 1);
  assert.strictEqual(buyerProvider.receivedPrompts.length, 0, 'the buyer must never be asked to respond to an ungrounded proposal');
});

test('an ungrounded BUYER proposal ends the negotiation as UNGROUNDED', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const productId = product.productId.toString();
  const hallucinatedId = new Types.ObjectId().toString();

  const merchantProvider = new ScriptedProvider([proposeJson('DIRECT', [productId])]);
  const buyerProvider = new ScriptedProvider([proposeJson('DIRECT', [hallucinatedId])]);

  const outcome = await negotiateCommercialDecision(input, { maxTotalAmount: 10000000 }, buyerProvider, merchantProvider);

  assert.strictEqual(outcome.kind, 'UNGROUNDED');
  assert.strictEqual(outcome.transcript.length, 2);
});

// --- 8. Asymmetric context: merchant never sees buyer budget ------------------

test('the merchant is never shown the buyer\'s budget; the buyer is', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const productId = product.productId.toString();
  const distinctiveBudget = 733399;

  const merchantProvider = new ScriptedProvider([proposeJson('DIRECT', [productId]), acceptJson]);
  const buyerProvider = new ScriptedProvider([walkAwayJson]);

  await negotiateCommercialDecision(input, { maxTotalAmount: distinctiveBudget }, buyerProvider, merchantProvider);

  const merchantPromptsText = JSON.stringify(merchantProvider.receivedPrompts);
  const buyerPromptsText = JSON.stringify(buyerProvider.receivedPrompts);
  assert.ok(!merchantPromptsText.includes(String(distinctiveBudget)), 'buyer budget leaked into merchant prompt');
  assert.ok(buyerPromptsText.includes(String(distinctiveBudget)), 'buyer context should carry its own budget');
});

// --- No mutation ---------------------------------------------------------------

test('does not mutate DecisionInput', async () => {
  const product = buildProduct();
  const input = buildDecisionInput({}, [product]);
  const productId = product.productId.toString();
  const inputSnapshot = JSON.parse(JSON.stringify(input));

  const merchantProvider = new ScriptedProvider([proposeJson('DIRECT', [productId])]);
  const buyerProvider = new ScriptedProvider([acceptJson]);

  await negotiateCommercialDecision(input, { maxTotalAmount: 10000000 }, buyerProvider, merchantProvider);

  assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), inputSnapshot);
});
