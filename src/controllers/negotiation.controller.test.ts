import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import type {
  createNegotiationController as CreateControllerFn,
  parseNegotiationRequestBody as ParseFn,
} from './negotiation.controller';
import type { LlmCompletionRequest, LlmCompletionResult, LlmProvider } from '../types/llm-provider.types';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Product as ProductModel } from '../models/product.model';
import type { MerchantPolicy as MerchantPolicyModel } from '../models/merchant-policy.model';
import type { Offer as OfferModel } from '../models/offer.model';

let createNegotiationController: typeof CreateControllerFn;
let parseNegotiationRequestBody: typeof ParseFn;
let Merchant: typeof MerchantModel;
let Product: typeof ProductModel;
let MerchantPolicy: typeof MerchantPolicyModel;
let Offer: typeof OfferModel;

before(async () => {
  const { connectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await connectTestDatabase('negotiation-controller');

  ({ createNegotiationController, parseNegotiationRequestBody } = await import('./negotiation.controller.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ Product } = await import('../models/product.model.js'));
  ({ MerchantPolicy } = await import('../models/merchant-policy.model.js'));
  ({ Offer } = await import('../models/offer.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await disconnectTestDatabase();
});

async function createMerchant(overrides: Record<string, unknown> = {}) {
  return Merchant.create({
    merchantCode: `merchant-${new Types.ObjectId().toString()}`,
    name: 'Test Merchant',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: true,
    ...overrides,
  });
}

async function createPolicy(merchantId: Types.ObjectId, overrides: Record<string, unknown> = {}) {
  return MerchantPolicy.create({
    merchantId,
    maxDiscountPercentage: 5,
    minMarginPercentage: 20,
    maxBundleSize: 3,
    maxOfferAmount: 5000000,
    maxTransactionValue: 10000000,
    allowedStrategies: ['DIRECT', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT', 'NONE'],
    requiresCustomerApproval: true,
    isActive: true,
    ...overrides,
  });
}

async function createProduct(merchantId: Types.ObjectId, overrides: Record<string, unknown> = {}) {
  return Product.create({
    merchantId,
    sku: `sku-${new Types.ObjectId().toString()}`,
    name: 'Headphones',
    description: 'A product.',
    category: 'Audio',
    attributes: {},
    price: 100000,
    cost: 50000,
    inventory: { quantity: 40, trackInventory: true, lowStockThreshold: 10 },
    isActive: true,
    complementaryProducts: [],
    substituteProducts: [],
    ...overrides,
  });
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

function proposeJson(productId: string): string {
  return JSON.stringify({
    action: 'PROPOSE',
    message: 'Direct purchase.',
    proposal: { strategy: 'DIRECT', lineItems: [{ productId, quantity: 1 }], explanation: 'Direct purchase.' },
  });
}

const acceptJson = JSON.stringify({ action: 'ACCEPT', message: 'Deal.' });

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

// --- Request parsing ---------------------------------------------------------

test('parseNegotiationRequestBody: accepts a minimal valid body', () => {
  const productId = new Types.ObjectId().toString();
  const result = parseNegotiationRequestBody({ requestedItems: [{ productId, quantity: 1 }], maxTotalAmount: 100000 });

  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  assert.strictEqual(result.value.maxTotalAmount, 100000);
});

test('parseNegotiationRequestBody: rejects a missing/invalid maxTotalAmount', () => {
  const productId = new Types.ObjectId().toString();
  assert.strictEqual(parseNegotiationRequestBody({ requestedItems: [{ productId, quantity: 1 }] }).ok, false);
  assert.strictEqual(
    parseNegotiationRequestBody({ requestedItems: [{ productId, quantity: 1 }], maxTotalAmount: -5 }).ok,
    false,
  );
  assert.strictEqual(
    parseNegotiationRequestBody({ requestedItems: [{ productId, quantity: 1 }], maxTotalAmount: 'lots' }).ok,
    false,
  );
});

test('parseNegotiationRequestBody: merchantId and other trusted fields are never read', () => {
  const productId = new Types.ObjectId().toString();
  const result = parseNegotiationRequestBody({
    requestedItems: [{ productId, quantity: 1 }],
    maxTotalAmount: 100000,
    merchantId: new Types.ObjectId().toString(),
    price: 1,
  });

  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  assert.strictEqual(Object.keys(result.value).length, 3); // requestedItems, customerId, maxTotalAmount
  assert.ok(!('merchantId' in result.value));
});

// --- Controller: outcomes ----------------------------------------------------

test('a valid request reaches OFFER_CREATED with 201', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id, { price: 100000, cost: 50000 });
  const merchantProvider = new ScriptedProvider([proposeJson(product._id.toString())]);
  const buyerProvider = new ScriptedProvider([acceptJson]);
  const controller = createNegotiationController({
    resolveMerchantId: () => merchant._id,
    getMerchantProvider: () => merchantProvider,
    getBuyerProvider: () => buyerProvider,
  });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({ requestedItems: [{ productId: product._id.toString(), quantity: 1 }], maxTotalAmount: 100000 }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 201);
  const body = captured.body as { success: boolean; data: { outcome: string; offer: unknown; transcript: unknown[] } };
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.data.outcome, 'OFFER_CREATED');
  assert.strictEqual(body.data.transcript.length, 2);
});

test('a malformed request body is rejected with 400 before any provider is invoked', async () => {
  const merchantProvider = new ScriptedProvider([]);
  const controller = createNegotiationController({
    resolveMerchantId: () => new Types.ObjectId(),
    getMerchantProvider: () => merchantProvider,
    getBuyerProvider: () => merchantProvider,
  });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ requestedItems: [] }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
});

test('NO_AGREEMENT returns 200 success, no Offer', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id);
  const merchantProvider = new ScriptedProvider([proposeJson(product._id.toString())]);
  const buyerProvider = new ScriptedProvider([JSON.stringify({ action: 'WALK_AWAY', message: 'no' })]);
  const controller = createNegotiationController({
    resolveMerchantId: () => merchant._id,
    getMerchantProvider: () => merchantProvider,
    getBuyerProvider: () => buyerProvider,
  });
  const { res, captured } = buildResponse();
  const countBefore = await Offer.countDocuments({ merchantId: merchant._id });

  await controller(
    buildRequest({ requestedItems: [{ productId: product._id.toString(), quantity: 1 }], maxTotalAmount: 100000 }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 200);
  const body = captured.body as { success: boolean; data: { outcome: string } };
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.data.outcome, 'NO_AGREEMENT');
  assert.strictEqual(await Offer.countDocuments({ merchantId: merchant._id }), countBefore);
});

test('BUDGET_EXCEEDED returns 409, no Offer', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id, { price: 1000000, cost: 500000 });
  const merchantProvider = new ScriptedProvider([proposeJson(product._id.toString())]);
  const buyerProvider = new ScriptedProvider([acceptJson]);
  const controller = createNegotiationController({
    resolveMerchantId: () => merchant._id,
    getMerchantProvider: () => merchantProvider,
    getBuyerProvider: () => buyerProvider,
  });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({ requestedItems: [{ productId: product._id.toString(), quantity: 1 }], maxTotalAmount: 500000 }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 409);
  assert.strictEqual((captured.body as { success: boolean }).success, false);
});

test('a client-supplied merchantId cannot override the server-derived merchant', async () => {
  const realMerchant = await createMerchant();
  await createPolicy(realMerchant._id);
  const otherMerchant = await createMerchant();
  const product = await createProduct(realMerchant._id, { price: 100000, cost: 50000 });
  const merchantProvider = new ScriptedProvider([proposeJson(product._id.toString())]);
  const buyerProvider = new ScriptedProvider([acceptJson]);
  const controller = createNegotiationController({
    resolveMerchantId: () => realMerchant._id,
    getMerchantProvider: () => merchantProvider,
    getBuyerProvider: () => buyerProvider,
  });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({
      requestedItems: [{ productId: product._id.toString(), quantity: 1 }],
      maxTotalAmount: 100000,
      merchantId: otherMerchant._id.toString(),
    }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 201);
  assert.strictEqual(await Offer.countDocuments({ merchantId: otherMerchant._id }), 0);
  assert.strictEqual(await Offer.countDocuments({ merchantId: realMerchant._id }), 1);
});

test('no raw provider error or secret ever appears in a response body', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id);
  const failingProvider: LlmProvider = {
    async complete() {
      throw new Error('super secret upstream detail xyz123');
    },
  };
  const controller = createNegotiationController({
    resolveMerchantId: () => merchant._id,
    getMerchantProvider: () => failingProvider,
    getBuyerProvider: () => failingProvider,
  });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({ requestedItems: [{ productId: product._id.toString(), quantity: 1 }], maxTotalAmount: 100000 }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 503);
  const serialized = JSON.stringify(captured.body);
  assert.ok(!serialized.includes('super secret upstream detail xyz123'));
});
