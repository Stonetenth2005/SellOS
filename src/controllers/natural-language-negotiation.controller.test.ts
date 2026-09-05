import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import type { createNaturalLanguageNegotiationController as CreateControllerFn } from './natural-language-negotiation.controller';
import type { LlmProvider } from '../types/llm-provider.types';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { MerchantPolicy as MerchantPolicyModel } from '../models/merchant-policy.model';
import type { Product as ProductModel } from '../models/product.model';

let createNaturalLanguageNegotiationController: typeof CreateControllerFn;
let Merchant: typeof MerchantModel;
let MerchantPolicy: typeof MerchantPolicyModel;
let Product: typeof ProductModel;

before(async () => {
  const { connectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await connectTestDatabase('natural-language-negotiation-controller');

  ({ createNaturalLanguageNegotiationController } = await import('./natural-language-negotiation.controller.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ MerchantPolicy } = await import('../models/merchant-policy.model.js'));
  ({ Product } = await import('../models/product.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await disconnectTestDatabase();
});

class ScriptedProvider implements LlmProvider {
  private callIndex = 0;
  constructor(private readonly responses: string[]) {}
  async complete() {
    const raw = this.responses[this.callIndex];
    this.callIndex += 1;
    if (raw === undefined) throw new Error('ScriptedProvider ran out of scripted responses');
    return { raw };
  }
}

function intentJson(fields: Record<string, unknown>): string {
  return JSON.stringify({ query: null, maxBudget: null, currency: null, preferences: null, quantity: null, ...fields });
}

function proposeJson(strategy: string, productIds: string[], overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    action: 'PROPOSE',
    message: `Proposing ${strategy}`,
    proposal: { strategy, lineItems: productIds.map((productId) => ({ productId, quantity: 1 })), explanation: `${strategy} offer`, ...overrides },
  });
}

const acceptJson = JSON.stringify({ action: 'ACCEPT', message: 'Deal.' });

// Discovery is cross-merchant and this whole file shares one DB connection
// across tests with no per-test cleanup, so every product/query gets a
// unique marker — otherwise a leftover product from an earlier test could be
// "discovered" instead of (or ranked above) the one a given test created.
function uniqueMarker(): string {
  return `Marker-${new Types.ObjectId().toString()}`;
}

function newCustomerRef(): string {
  return `cust-${new Types.ObjectId().toString()}`;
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

interface Captured {
  statusCode?: number;
  body?: unknown;
}

function buildRequest(body: unknown): Request {
  return { body } as unknown as Request;
}

function buildResponse(): { res: Response; captured: Captured } {
  const captured: Captured = {};
  const res = {
    status(code: number) {
      captured.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      captured.body = payload;
      return res;
    },
  } as unknown as Response;
  return { res, captured };
}

test('a message with no extractable query returns 200 NEEDS_CLARIFICATION', async () => {
  const intentProvider = new ScriptedProvider([intentJson({})]);
  const controller = createNaturalLanguageNegotiationController({
    getIntentProvider: () => intentProvider,
    getBuyerProvider: () => new ScriptedProvider([]),
    getMerchantProvider: () => new ScriptedProvider([]),
  });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ message: 'I want to buy something', customerRef: newCustomerRef() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 200);
  const body = captured.body as { success: boolean; data: { outcome: string; missing: string[]; question: string } };
  assert.strictEqual(body.data.outcome, 'NEEDS_CLARIFICATION');
  assert.deepStrictEqual(body.data.missing, ['query']);
  assert.ok(body.data.question.length > 0);
});

test('an empty/missing message is rejected with 400', async () => {
  const controller = createNaturalLanguageNegotiationController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ customerRef: newCustomerRef() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
});

test('an overlong message is rejected with 400', async () => {
  const controller = createNaturalLanguageNegotiationController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ message: 'x'.repeat(10000), customerRef: newCustomerRef() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
});

test('a missing customerRef is rejected with 400', async () => {
  const controller = createNaturalLanguageNegotiationController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ message: 'shoes' }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
});

test('an empty customerRef is rejected with 400', async () => {
  const controller = createNaturalLanguageNegotiationController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ message: 'shoes', customerRef: '' }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
});

test('a READY intent with no matching product returns 200 NO_MATCHING_PRODUCT', async () => {
  const marker = uniqueMarker();
  await createMerchantWithPolicy();
  const intentProvider = new ScriptedProvider([intentJson({ query: marker, maxBudget: 4800 })]);
  const controller = createNaturalLanguageNegotiationController({
    getIntentProvider: () => intentProvider,
    getBuyerProvider: () => new ScriptedProvider([]),
    getMerchantProvider: () => new ScriptedProvider([]),
  });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ message: `${marker} under ₹4,800`, customerRef: newCustomerRef() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 200);
  const body = captured.body as { data: { outcome: string; intent: { query: string; maxBudget: number } } };
  assert.strictEqual(body.data.outcome, 'NO_MATCHING_PRODUCT');
  assert.strictEqual(body.data.intent.query, marker);
  assert.strictEqual(body.data.intent.maxBudget, 480000);
});

test('the golden path returns 201 OFFER_CREATED, reusing the existing Offer serialization, on a merchant discovered from the catalogue', async () => {
  const marker = uniqueMarker();
  const merchant = await createMerchantWithPolicy(5);
  const product = await createHeadphones(merchant._id, marker, 499900);
  const intentProvider = new ScriptedProvider([
    intentJson({ query: marker, maxBudget: 4800, preferences: ['long battery life'] }),
  ]);
  const merchantProvider = new ScriptedProvider([proposeJson('DISCOUNT', [product._id.toString()], { proposedDiscountPercentage: 4 })]);
  const buyerProvider = new ScriptedProvider([acceptJson]);
  const controller = createNaturalLanguageNegotiationController({
    getIntentProvider: () => intentProvider,
    getBuyerProvider: () => buyerProvider,
    getMerchantProvider: () => merchantProvider,
  });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({ message: `I want good ${marker} under ₹4,800 with long battery life`, customerRef: newCustomerRef() }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 201);
  const body = captured.body as {
    success: boolean;
    data: { outcome: string; offer: { finalAmount: number; merchantId: string }; intent: { query: string; preferences: string[] } };
  };
  assert.strictEqual(body.data.outcome, 'OFFER_CREATED');
  assert.ok(body.data.offer.finalAmount <= 480000);
  assert.strictEqual(body.data.offer.merchantId, merchant._id.toString());
  assert.strictEqual(body.data.intent.query, marker);
  assert.deepStrictEqual(body.data.intent.preferences, ['long battery life']);
});

test('a previousIntent echoed by the client is sanitized, not blindly trusted', async () => {
  const marker = uniqueMarker();
  await createMerchantWithPolicy();
  const intentProvider = new ScriptedProvider([intentJson({ maxBudget: 4800 })]);
  const controller = createNaturalLanguageNegotiationController({
    getIntentProvider: () => intentProvider,
    getBuyerProvider: () => new ScriptedProvider([]),
    getMerchantProvider: () => new ScriptedProvider([]),
  });
  const { res, captured } = buildResponse();

  // A tampered previousIntent trying to smuggle an absurd budget through the
  // echo channel — sanitizeExtractedFields must drop it deterministically.
  await controller(
    buildRequest({ message: 'under ₹4,800', customerRef: newCustomerRef(), previousIntent: { query: marker, maxBudget: -999 } }),
    res,
    () => undefined,
  );

  // maxBudget from the tampered previousIntent is dropped; the fresh
  // extraction's own maxBudget (480000) is what actually applies — this
  // should proceed toward product resolution, not clarify AGAIN for budget,
  // and never surfaces the negative value anywhere.
  assert.notStrictEqual(captured.statusCode, 400);
  assert.ok(!JSON.stringify(captured.body).includes('-999'));
});
