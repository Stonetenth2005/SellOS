import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import type {
  createCommercialDecisionController as CreateControllerFn,
  parseDecisionRequestBody as ParseFn,
  resolveDemoMerchantId as ResolveFn,
} from './decision.controller';
import type { LlmCompletionRequest, LlmCompletionResult, LlmProvider } from '../types/llm-provider.types';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { MerchantPolicy as MerchantPolicyModel } from '../models/merchant-policy.model';
import type { Product as ProductModel } from '../models/product.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';

let createCommercialDecisionController: typeof CreateControllerFn;
let parseDecisionRequestBody: typeof ParseFn;
let resolveDemoMerchantId: typeof ResolveFn;
let Merchant: typeof MerchantModel;
let MerchantPolicy: typeof MerchantPolicyModel;
let Product: typeof ProductModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;

before(async () => {
  const { connectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await connectTestDatabase('decision-controller');

  ({ createCommercialDecisionController, parseDecisionRequestBody, resolveDemoMerchantId } = await import(
    './decision.controller.js'
  ));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ MerchantPolicy } = await import('../models/merchant-policy.model.js'));
  ({ Product } = await import('../models/product.model.js'));
  ({ Customer } = await import('../models/customer.model.js'));
  ({ Offer } = await import('../models/offer.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await disconnectTestDatabase();
});

async function createMerchant(overrides: Record<string, unknown> = {}) {
  return Merchant.create({
    merchantCode: `merchant-${new Types.ObjectId().toString()}`,
    name: 'Demo Merchant',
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

async function createCustomer(merchantId: Types.ObjectId, overrides: Record<string, unknown> = {}) {
  return Customer.create({
    merchantId,
    customerRef: `cust-${new Types.ObjectId().toString()}`,
    ...overrides,
  });
}

class FixedProvider implements LlmProvider {
  public calls = 0;
  constructor(private readonly raw: string) {}
  async complete(_request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    this.calls += 1;
    return { raw: this.raw };
  }
}

class RejectingProvider implements LlmProvider {
  constructor(private readonly error: Error) {}
  async complete(_request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    throw this.error;
  }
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

// --- Request parsing (allow-list extraction) --------------------------------

test('parseDecisionRequestBody: accepts a minimal valid body', () => {
  const productId = new Types.ObjectId().toString();
  const result = parseDecisionRequestBody({ requestedItems: [{ productId, quantity: 2 }] });

  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  assert.strictEqual(result.value.requestedItems[0].productId.toString(), productId);
  assert.strictEqual(result.value.requestedItems[0].quantity, 2);
  assert.strictEqual(result.value.customerId, undefined);
});

test('parseDecisionRequestBody: rejects an empty/missing requestedItems', () => {
  assert.strictEqual(parseDecisionRequestBody({}).ok, false);
  assert.strictEqual(parseDecisionRequestBody({ requestedItems: [] }).ok, false);
});

test('parseDecisionRequestBody: rejects an invalid productId format', () => {
  const result = parseDecisionRequestBody({ requestedItems: [{ productId: 'not-an-id', quantity: 1 }] });
  assert.strictEqual(result.ok, false);
});

test('parseDecisionRequestBody: rejects a non-positive-integer quantity', () => {
  const productId = new Types.ObjectId().toString();
  assert.strictEqual(parseDecisionRequestBody({ requestedItems: [{ productId, quantity: 0 }] }).ok, false);
  assert.strictEqual(parseDecisionRequestBody({ requestedItems: [{ productId, quantity: 1.5 }] }).ok, false);
});

test('parseDecisionRequestBody: merchantId, price, cost, and other trusted fields in the body are never read', () => {
  const productId = new Types.ObjectId().toString();
  const foreignMerchantId = new Types.ObjectId().toString();
  const result = parseDecisionRequestBody({
    requestedItems: [{ productId, quantity: 1, unitPrice: 1, unitCost: 1 }],
    merchantId: foreignMerchantId,
    price: 1,
    finalAmount: 1,
    policyValidation: { passed: true },
  });

  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  assert.strictEqual(Object.keys(result.value).length, 2); // requestedItems, customerId only
  assert.ok(!('merchantId' in result.value));
});

// --- resolveDemoMerchantId ---------------------------------------------------

// `env` (src/config/env.config.ts) snapshots process.env ONCE at module
// import time, like every other field there (mongodbUri, geminiApiKey,
// ...) — and DEMO_MERCHANT_ID is now genuinely configured in .env (required
// for the demo to actually work), so these tests exercise the guard logic
// via the explicit `rawOverride` parameter rather than depending on ambient
// process.env state. Production code never passes an override — the real
// call site always calls resolveDemoMerchantId() with no argument, reading
// env.demoMerchantId. The happy path using the REAL configured value is
// covered end-to-end by the controller tests below via resolveMerchantId
// overrides, which is the exact seam production code uses.
test('resolveDemoMerchantId: throws when not configured', () => {
  assert.throws(() => resolveDemoMerchantId(''));
});

test('resolveDemoMerchantId: throws when the configured value is not a valid id', () => {
  assert.throws(() => resolveDemoMerchantId('not-a-valid-id'));
});

test('resolveDemoMerchantId: returns the given valid id', () => {
  const id = new Types.ObjectId();
  assert.strictEqual(resolveDemoMerchantId(id.toString()).toString(), id.toString());
});

// --- Controller: end-to-end outcomes ----------------------------------------

test('1. a valid request invokes the real pipeline and returns 201 with the persisted Offer', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id, { price: 100000, cost: 50000 });
  const provider = new FixedProvider(
    JSON.stringify({
      strategy: 'DIRECT',
      lineItems: [{ productId: product._id.toString(), quantity: 1 }],
      explanation: 'Direct purchase.',
    }),
  );
  const controller = createCommercialDecisionController({
    getProvider: () => provider,
    resolveMerchantId: () => merchant._id,
  });
  const { res, captured } = buildResponse();
  let nextCalled = false;

  await controller(buildRequest({ requestedItems: [{ productId: product._id.toString(), quantity: 1 }] }), res, () => {
    nextCalled = true;
  });

  assert.strictEqual(nextCalled, false);
  assert.strictEqual(provider.calls, 1);
  assert.strictEqual(captured.statusCode, 201);
  const body = captured.body as { success: boolean; data: { outcome: string; offer: { originalAmount: number } } };
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.data.outcome, 'OFFER_CREATED');
  assert.strictEqual(body.data.offer.originalAmount, 100000);

  const stored = await Offer.findOne({ merchantId: merchant._id });
  assert.ok(stored);
});

test('2. a malformed request is rejected with 400 before the pipeline runs', async () => {
  const provider = new FixedProvider('irrelevant');
  const controller = createCommercialDecisionController({
    getProvider: () => provider,
    resolveMerchantId: () => new Types.ObjectId(),
  });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ requestedItems: [] }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
  assert.strictEqual(provider.calls, 0);
  assert.strictEqual((captured.body as { success: boolean }).success, false);
});

test('5. a missing product reference is rejected with 400 during DecisionInput assembly, no pipeline call', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const provider = new FixedProvider('irrelevant');
  const controller = createCommercialDecisionController({
    getProvider: () => provider,
    resolveMerchantId: () => merchant._id,
  });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({ requestedItems: [{ productId: new Types.ObjectId().toString(), quantity: 1 }] }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 400);
  assert.strictEqual(provider.calls, 0);
});

test('6. NO_RECOMMENDATION returns 200 success with no persisted Offer', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id);
  const provider = new FixedProvider(JSON.stringify({ strategy: 'NONE', lineItems: [], explanation: 'Nothing fits.' }));
  const controller = createCommercialDecisionController({
    getProvider: () => provider,
    resolveMerchantId: () => merchant._id,
  });
  const { res, captured } = buildResponse();
  const countBefore = await Offer.countDocuments({ merchantId: merchant._id });

  await controller(buildRequest({ requestedItems: [{ productId: product._id.toString(), quantity: 1 }] }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 200);
  const body = captured.body as { success: boolean; data: { outcome: string; explanation: string } };
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.data.outcome, 'NO_RECOMMENDATION');
  assert.strictEqual(body.data.explanation, 'Nothing fits.');
  assert.strictEqual(await Offer.countDocuments({ merchantId: merchant._id }), countBefore);
});

test('7. UNGROUNDED returns 422 with no persisted Offer', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id);
  const provider = new FixedProvider(
    JSON.stringify({
      strategy: 'DIRECT',
      lineItems: [{ productId: new Types.ObjectId().toString(), quantity: 1 }], // hallucinated
      explanation: 'Nonexistent product.',
    }),
  );
  const controller = createCommercialDecisionController({
    getProvider: () => provider,
    resolveMerchantId: () => merchant._id,
  });
  const { res, captured } = buildResponse();
  const countBefore = await Offer.countDocuments({ merchantId: merchant._id });

  await controller(buildRequest({ requestedItems: [{ productId: product._id.toString(), quantity: 1 }] }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 422);
  assert.strictEqual((captured.body as { success: boolean }).success, false);
  assert.strictEqual(await Offer.countDocuments({ merchantId: merchant._id }), countBefore);
});

test('8. VALIDATION_FAILED returns 409 with a policy-violation message, no persisted Offer', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id, { maxDiscountPercentage: 5 });
  const product = await createProduct(merchant._id, { price: 1000000, cost: 700000 });
  const provider = new FixedProvider(
    JSON.stringify({
      strategy: 'DIRECT',
      lineItems: [{ productId: product._id.toString(), quantity: 1 }],
      proposedDiscountPercentage: 50,
      explanation: 'Big discount.',
    }),
  );
  const controller = createCommercialDecisionController({
    getProvider: () => provider,
    resolveMerchantId: () => merchant._id,
  });
  const { res, captured } = buildResponse();
  const countBefore = await Offer.countDocuments({ merchantId: merchant._id });

  await controller(buildRequest({ requestedItems: [{ productId: product._id.toString(), quantity: 1 }] }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 409);
  const body = captured.body as { success: boolean; message: string };
  assert.strictEqual(body.success, false);
  assert.ok(body.message.includes('MAX_DISCOUNT_PERCENTAGE'));
  assert.strictEqual(await Offer.countDocuments({ merchantId: merchant._id }), countBefore);
});

test('9. malformed agent output returns 502 with a generic message, no persisted Offer', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id);
  const provider = new FixedProvider('this is not JSON at all, from the model');
  const controller = createCommercialDecisionController({
    getProvider: () => provider,
    resolveMerchantId: () => merchant._id,
  });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ requestedItems: [{ productId: product._id.toString(), quantity: 1 }] }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 502);
  const body = captured.body as { success: boolean; message: string };
  assert.strictEqual(body.success, false);
  assert.ok(!body.message.includes('this is not JSON at all, from the model'), 'raw model output leaked into the response');
});

test('provider error/timeout returns 503 with a generic message, never the raw provider error, no persisted Offer', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id);
  const provider = new RejectingProvider(new Error('super secret upstream failure detail xyz123'));
  const controller = createCommercialDecisionController({
    getProvider: () => provider,
    resolveMerchantId: () => merchant._id,
  });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ requestedItems: [{ productId: product._id.toString(), quantity: 1 }] }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 503);
  const body = captured.body as { success: boolean; message: string };
  assert.strictEqual(body.success, false);
  assert.ok(!body.message.includes('super secret upstream failure detail xyz123'), 'raw provider error leaked into the response');
  assert.strictEqual(await Offer.countDocuments({ merchantId: merchant._id }), 0);
});

// --- Trust boundary: client cannot override the server-derived merchant ----

test('12. a client-supplied merchantId in the body cannot override the server-derived merchant', async () => {
  const realMerchant = await createMerchant();
  await createPolicy(realMerchant._id);
  const product = await createProduct(realMerchant._id, { price: 100000, cost: 50000 });

  const otherMerchant = await createMerchant();

  const provider = new FixedProvider(
    JSON.stringify({
      strategy: 'DIRECT',
      lineItems: [{ productId: product._id.toString(), quantity: 1 }],
      explanation: 'Direct purchase.',
    }),
  );
  const controller = createCommercialDecisionController({
    getProvider: () => provider,
    resolveMerchantId: () => realMerchant._id, // the server-side "demo" resolution
  });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({
      requestedItems: [{ productId: product._id.toString(), quantity: 1 }],
      merchantId: otherMerchant._id.toString(), // attacker/mistaken client input
    }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 201);
  const stored = await Offer.findOne({ merchantId: realMerchant._id });
  assert.ok(stored);
  assert.strictEqual(stored?.merchantId.toString(), realMerchant._id.toString());
  assert.strictEqual(await Offer.countDocuments({ merchantId: otherMerchant._id }), 0);
});

test('a customerId belonging to a different merchant cannot be used to escape the merchant boundary', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id);
  const otherMerchant = await createMerchant();
  const foreignCustomer = await createCustomer(otherMerchant._id);

  const provider = new FixedProvider('irrelevant');
  const controller = createCommercialDecisionController({
    getProvider: () => provider,
    resolveMerchantId: () => merchant._id,
  });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({
      requestedItems: [{ productId: product._id.toString(), quantity: 1 }],
      customerId: foreignCustomer._id.toString(),
    }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 400);
  assert.strictEqual(provider.calls, 0);
});

test('an unexpected/misconfigured merchant is forwarded to next() and never given a specific message', async () => {
  const provider = new FixedProvider('irrelevant');
  const controller = createCommercialDecisionController({
    getProvider: () => provider,
    resolveMerchantId: () => new Types.ObjectId(), // does not exist
  });
  const { res } = buildResponse();
  let forwardedError: unknown;

  await controller(buildRequest({ requestedItems: [{ productId: new Types.ObjectId().toString(), quantity: 1 }] }), res, (err) => {
    forwardedError = err;
  });

  assert.ok(forwardedError instanceof Error);
});
