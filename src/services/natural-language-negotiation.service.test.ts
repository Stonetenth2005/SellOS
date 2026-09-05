import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { runNaturalLanguageNegotiation as RunFn } from './natural-language-negotiation.service';
import type { LlmCompletionRequest, LlmCompletionResult, LlmProvider } from '../types/llm-provider.types';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { MerchantPolicy as MerchantPolicyModel } from '../models/merchant-policy.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Product as ProductModel } from '../models/product.model';
import type { AuditEvent as AuditEventModel } from '../models/audit-event.model';

let runNaturalLanguageNegotiation: typeof RunFn;
let Merchant: typeof MerchantModel;
let MerchantPolicy: typeof MerchantPolicyModel;
let Customer: typeof CustomerModel;
let Product: typeof ProductModel;
let AuditEvent: typeof AuditEventModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('natural-language-negotiation-service');

  ({ runNaturalLanguageNegotiation } = await import('./natural-language-negotiation.service.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ MerchantPolicy } = await import('../models/merchant-policy.model.js'));
  ({ Customer } = await import('../models/customer.model.js'));
  ({ Product } = await import('../models/product.model.js'));
  ({ AuditEvent } = await import('../models/audit-event.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

class ScriptedProvider implements LlmProvider {
  private callIndex = 0;
  public receivedPrompts: LlmCompletionRequest[] = [];
  constructor(private readonly responses: string[]) {}
  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    this.receivedPrompts.push(request);
    const raw = this.responses[this.callIndex];
    this.callIndex += 1;
    if (raw === undefined) throw new Error('ScriptedProvider ran out of scripted responses');
    return { raw };
  }
}

class FailingProvider implements LlmProvider {
  async complete(): Promise<LlmCompletionResult> {
    throw new Error('upstream failure');
  }
}

function intentJson(fields: Record<string, unknown>): string {
  return JSON.stringify({ query: null, maxBudget: null, currency: null, preferences: null, quantity: null, ...fields });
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

// Discovery is now cross-merchant and this whole file shares one DB
// connection across tests with no per-test cleanup, so every product/query
// gets a unique marker — otherwise a leftover product from an earlier test
// could be "discovered" instead of (or ranked above) the one a given test
// actually created.
function uniqueMarker(): string {
  return `Marker-${new Types.ObjectId().toString()}`;
}

async function createMerchantWithPolicy(maxDiscountPercentage = 5) {
  const merchant = await Merchant.create({
    merchantCode: `merchant-${new Types.ObjectId().toString()}`,
    name: 'Test Merchant',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: true,
  });
  await MerchantPolicy.create({
    merchantId: merchant._id,
    maxDiscountPercentage,
    minMarginPercentage: 10,
    maxBundleSize: 3,
    maxOfferAmount: 5000000,
    maxTransactionValue: 10000000,
    allowedStrategies: ['DIRECT', 'DISCOUNT'],
    requiresCustomerApproval: false,
    isActive: true,
  });
  return merchant;
}

async function createHeadphones(merchantId: Types.ObjectId, marker: string, price = 499900) {
  return Product.create({
    merchantId,
    name: marker,
    description: 'Over-ear wireless headphones with long battery life.',
    category: 'Audio',
    attributes: {},
    price,
    cost: 250000,
    inventory: { quantity: 20, trackInventory: true },
    isActive: true,
    complementaryProducts: [],
    substituteProducts: [],
  });
}

function newCustomerRef(): string {
  return `cust-${new Types.ObjectId().toString()}`;
}

// --- Clarification: no DB interaction needed before READY -------------------

test('a vague message with no extractable query returns NEEDS_CLARIFICATION, never touching negotiation', async () => {
  const intentProvider = new ScriptedProvider([intentJson({})]);
  const negotiationProviderThatMustNotBeCalled = new FailingProvider();

  const outcome = await runNaturalLanguageNegotiation(
    { customerRef: newCustomerRef(), message: 'I want to buy something' },
    intentProvider,
    negotiationProviderThatMustNotBeCalled,
    negotiationProviderThatMustNotBeCalled,
  );

  assert.strictEqual(outcome.kind, 'NEEDS_CLARIFICATION');
  if (outcome.kind === 'NEEDS_CLARIFICATION') {
    assert.deepStrictEqual(outcome.missing, ['query']);
  }
});

test('a previously-gathered query merges with a newly-extracted budget and proceeds past clarification', async () => {
  const marker = uniqueMarker();
  const merchant = await createMerchantWithPolicy();
  await createHeadphones(merchant._id, marker, 249900); // comfortably within budget, no discount needed
  const intentProvider = new ScriptedProvider([intentJson({ maxBudget: 4800, currency: 'INR' })]);
  const merchantProvider = new ScriptedProvider([]);
  const buyerProvider = new ScriptedProvider([]);

  // Simulate the second turn of a clarification conversation: the customer
  // already said the product query (echoed back as previousIntent), and now
  // answers the budget question.
  const outcome = await runNaturalLanguageNegotiation(
    { customerRef: newCustomerRef(), message: 'under ₹4,800', previousIntent: { query: marker } },
    intentProvider,
    merchantProvider,
    buyerProvider,
  );

  assert.notStrictEqual(outcome.kind, 'NEEDS_CLARIFICATION');
});

// --- No matching product ------------------------------------------------------

test('a READY intent with nothing matching in the catalogue returns NO_MATCHING_PRODUCT', async () => {
  const marker = uniqueMarker(); // guaranteed to match nothing, including leftover data from other tests
  await createMerchantWithPolicy();
  const intentProvider = new ScriptedProvider([intentJson({ query: marker, maxBudget: 4800 })]);

  const outcome = await runNaturalLanguageNegotiation(
    { customerRef: newCustomerRef(), message: `${marker} under ₹4,800` },
    intentProvider,
    new ScriptedProvider([]),
    new ScriptedProvider([]),
  );

  assert.strictEqual(outcome.kind, 'NO_MATCHING_PRODUCT');
});

// --- Golden path: message -> intent -> product match -> negotiation -> OFFER_CREATED --

test('golden path: a natural-language message negotiates a real Offer within budget, on a merchant discovered from the catalogue', async () => {
  const marker = uniqueMarker();
  const merchant = await createMerchantWithPolicy(5);
  const product = await createHeadphones(merchant._id, marker, 499900); // needs ~4% discount to reach 480000
  const customerRef = newCustomerRef();
  const intentProvider = new ScriptedProvider([
    intentJson({ query: marker, maxBudget: 4800, currency: 'INR', preferences: ['long battery life'] }),
  ]);
  const merchantProvider = new ScriptedProvider([
    proposeJson('DISCOUNT', [product._id.toString()], { proposedDiscountPercentage: 4 }),
  ]);
  const buyerProvider = new ScriptedProvider([acceptJson]);

  const outcome = await runNaturalLanguageNegotiation(
    { customerRef, message: `I want good ${marker} under ₹4,800 with long battery life` },
    intentProvider,
    buyerProvider,
    merchantProvider,
  );

  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind === 'OFFER_CREATED') {
    assert.ok(outcome.offer.finalAmount <= 480000, 'the negotiated Offer must respect the extracted budget ceiling');
    assert.ok(outcome.offer.finalAmount < 499900, 'the final amount is independently negotiated/validated, not the LLM\'s own claim');
    assert.strictEqual(outcome.offer.lineItems[0].productId.toString(), product._id.toString());
    assert.strictEqual(outcome.offer.merchantId.toString(), merchant._id.toString(), 'the discovered merchant, never a caller-supplied one');
    assert.strictEqual(outcome.intent.query, marker);
    assert.strictEqual(outcome.intent.maxBudget, 480000);
    assert.deepStrictEqual(outcome.intent.preferences, ['long battery life']);
  }

  // Discovering this merchant for this customerRef for the first time must
  // have auto-provisioned exactly the Customer record the pipeline needed.
  const provisioned = await Customer.findOne({ merchantId: merchant._id, customerRef });
  assert.ok(provisioned, 'a merchant-scoped Customer record must be auto-provisioned on first discovery');
});

test('the resolved intent is also attached to a NO_MATCHING_PRODUCT outcome', async () => {
  const marker = uniqueMarker();
  await createMerchantWithPolicy();
  const intentProvider = new ScriptedProvider([intentJson({ query: marker, maxBudget: 4800 })]);

  const outcome = await runNaturalLanguageNegotiation(
    { customerRef: newCustomerRef(), message: `${marker} under ₹4,800` },
    intentProvider,
    new ScriptedProvider([]),
    new ScriptedProvider([]),
  );

  assert.strictEqual(outcome.kind, 'NO_MATCHING_PRODUCT');
  if (outcome.kind === 'NO_MATCHING_PRODUCT') {
    assert.strictEqual(outcome.intent.query, marker);
  }
});

// --- Budget enforcement is still the existing deterministic gate ------------

test('a negotiated amount above the extracted budget is rejected as BUDGET_EXCEEDED, never trusted from the LLM', async () => {
  const marker = uniqueMarker();
  const merchant = await createMerchantWithPolicy(5);
  const product = await createHeadphones(merchant._id, marker, 499900);
  const intentProvider = new ScriptedProvider([intentJson({ query: marker, maxBudget: 4800 })]);
  const merchantProvider = new ScriptedProvider([proposeJson('DIRECT', [product._id.toString()])]); // no discount — stays at 499900
  const buyerProvider = new ScriptedProvider([acceptJson]);

  const outcome = await runNaturalLanguageNegotiation(
    { customerRef: newCustomerRef(), message: `${marker} under ₹4,800` },
    intentProvider,
    buyerProvider,
    merchantProvider,
  );

  assert.strictEqual(outcome.kind, 'BUDGET_EXCEEDED');
});

// --- Negotiation failure (agent behavior, not a deterministic gate) ---------

test('a WALK_AWAY negotiation surfaces as NO_AGREEMENT, carrying the transcript through unchanged', async () => {
  const marker = uniqueMarker();
  const merchant = await createMerchantWithPolicy(5);
  const product = await createHeadphones(merchant._id, marker, 499900);
  const intentProvider = new ScriptedProvider([intentJson({ query: marker, maxBudget: 4800 })]);
  const merchantProvider = new ScriptedProvider([proposeJson('DIRECT', [product._id.toString()])]);
  const buyerProvider = new ScriptedProvider([walkAwayJson]);

  const outcome = await runNaturalLanguageNegotiation(
    { customerRef: newCustomerRef(), message: `${marker} under ₹4,800` },
    intentProvider,
    buyerProvider,
    merchantProvider,
  );

  assert.strictEqual(outcome.kind, 'NO_AGREEMENT');
  if (outcome.kind === 'NO_AGREEMENT') {
    assert.ok(outcome.transcript.length > 0);
  }
});

// --- Intent extraction provider failure ---------------------------------------

test('an intent-extraction provider failure surfaces as INTENT_PROVIDER_ERROR, never crashes', async () => {
  const outcome = await runNaturalLanguageNegotiation(
    { customerRef: newCustomerRef(), message: 'I want shoes' },
    new FailingProvider(),
    new ScriptedProvider([]),
    new ScriptedProvider([]),
  );

  assert.strictEqual(outcome.kind, 'INTENT_PROVIDER_ERROR');
});

// --- Cross-merchant discovery -------------------------------------------------

test('discovery picks the best match across two different merchants, not a caller-specified one', async () => {
  const marker = uniqueMarker();
  const cheaperMerchant = await createMerchantWithPolicy(10);
  const pricierMerchant = await createMerchantWithPolicy(10);
  const cheaperProduct = await createHeadphones(cheaperMerchant._id, marker, 300000); // priced well above the fixed 250000 cost, to clear the 10% minMarginPercentage at full price
  await createHeadphones(pricierMerchant._id, marker, 499900);
  const intentProvider = new ScriptedProvider([intentJson({ query: marker, maxBudget: 4800 })]);
  const merchantProvider = new ScriptedProvider([proposeJson('DIRECT', [cheaperProduct._id.toString()])]);
  const buyerProvider = new ScriptedProvider([acceptJson]);

  const outcome = await runNaturalLanguageNegotiation(
    { customerRef: newCustomerRef(), message: `${marker} under ₹4,800` },
    intentProvider,
    buyerProvider,
    merchantProvider,
  );

  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind === 'OFFER_CREATED') {
    assert.strictEqual(outcome.offer.merchantId.toString(), cheaperMerchant._id.toString());
  }
});

test('the same customerRef discovered into two different merchants gets one Customer record per merchant, never sharing one across merchants', async () => {
  const markerA = uniqueMarker();
  const markerB = uniqueMarker();
  const merchantA = await createMerchantWithPolicy(5);
  const merchantB = await createMerchantWithPolicy(5);
  const productA = await createHeadphones(merchantA._id, markerA, 249900);
  const productB = await createHeadphones(merchantB._id, markerB, 249900);
  const customerRef = newCustomerRef();

  await runNaturalLanguageNegotiation(
    { customerRef, message: `${markerA} under ₹4,800` },
    new ScriptedProvider([intentJson({ query: markerA, maxBudget: 4800 })]),
    new ScriptedProvider([acceptJson]),
    new ScriptedProvider([proposeJson('DIRECT', [productA._id.toString()])]),
  );
  await runNaturalLanguageNegotiation(
    { customerRef, message: `${markerB} under ₹4,800` },
    new ScriptedProvider([intentJson({ query: markerB, maxBudget: 4800 })]),
    new ScriptedProvider([acceptJson]),
    new ScriptedProvider([proposeJson('DIRECT', [productB._id.toString()])]),
  );

  const customerAtA = await Customer.findOne({ merchantId: merchantA._id, customerRef });
  const customerAtB = await Customer.findOne({ merchantId: merchantB._id, customerRef });
  assert.ok(customerAtA);
  assert.ok(customerAtB);
  assert.notStrictEqual(customerAtA?._id.toString(), customerAtB?._id.toString());
});

// --- Merchant Console "Live Activity" wiring (docs/decision-contract.md §26) --

test('a golden-path negotiation records INTENT_RECEIVED, CATALOG_SEARCHED, PRODUCT_SELECTED, POLICY_CHECKED, and OFFER_CREATED AuditEvents for the discovered merchant', async () => {
  const marker = uniqueMarker();
  const merchant = await createMerchantWithPolicy(5);
  const product = await createHeadphones(merchant._id, marker, 499900);
  const intentProvider = new ScriptedProvider([intentJson({ query: marker, maxBudget: 4800, preferences: ['long battery life'] })]);
  const merchantProvider = new ScriptedProvider([proposeJson('DISCOUNT', [product._id.toString()], { proposedDiscountPercentage: 4 })]);
  const buyerProvider = new ScriptedProvider([acceptJson]);

  const outcome = await runNaturalLanguageNegotiation(
    { customerRef: newCustomerRef(), message: `I want ${marker} under ₹4,800 with long battery life` },
    intentProvider,
    buyerProvider,
    merchantProvider,
  );
  assert.strictEqual(outcome.kind, 'OFFER_CREATED');

  const events = await AuditEvent.find({ merchantId: merchant._id }).sort({ createdAt: 1 });
  const types = events.map((e) => e.eventType);
  assert.deepStrictEqual(types, ['INTENT_RECEIVED', 'CATALOG_SEARCHED', 'PRODUCT_SELECTED', 'POLICY_CHECKED', 'OFFER_CREATED']);
  assert.ok(events.every((e) => e.merchantId.toString() === merchant._id.toString()));
});

test('a VALIDATION_FAILED outcome records a POLICY_CHECKED event with passed:false and the violation messages', async () => {
  const marker = uniqueMarker();
  const merchant = await createMerchantWithPolicy(2); // only 2% max discount
  // Priced AT the budget (0% discount needed) so catalog matching qualifies
  // it — VALIDATION_FAILED must come from the agent proposing MORE discount
  // than the policy allows, not from failing to match in the first place.
  const product = await createHeadphones(merchant._id, marker, 500000);
  const intentProvider = new ScriptedProvider([intentJson({ query: marker, maxBudget: 5000 })]);
  const merchantProvider = new ScriptedProvider([
    proposeJson('DISCOUNT', [product._id.toString()], { proposedDiscountPercentage: 10 }), // exceeds the merchant's own 2% cap -> VALIDATION_FAILED
  ]);
  const buyerProvider = new ScriptedProvider([acceptJson]);

  const outcome = await runNaturalLanguageNegotiation(
    { customerRef: newCustomerRef(), message: `${marker}` },
    intentProvider,
    buyerProvider,
    merchantProvider,
  );
  assert.strictEqual(outcome.kind, 'VALIDATION_FAILED');

  const events = await AuditEvent.find({ merchantId: merchant._id, eventType: 'POLICY_CHECKED' });
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].policyResult?.passed, false);
  assert.ok(events[0].policyResult?.violations && events[0].policyResult.violations.length > 0);
});

test('no AuditEvent is ever written when no merchant is discovered (NO_MATCHING_PRODUCT) — there is no merchant to attribute it to', async () => {
  const marker = uniqueMarker(); // guaranteed to match nothing
  await createMerchantWithPolicy();
  const intentProvider = new ScriptedProvider([intentJson({ query: marker, maxBudget: 4800 })]);

  const outcome = await runNaturalLanguageNegotiation(
    { customerRef: newCustomerRef(), message: `${marker} under ₹4,800` },
    intentProvider,
    new ScriptedProvider([]),
    new ScriptedProvider([]),
  );
  assert.strictEqual(outcome.kind, 'NO_MATCHING_PRODUCT');

  const events = await AuditEvent.find({ 'metadata.query': marker });
  assert.strictEqual(events.length, 0);
});
