import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import type {
  createAcceptOfferController as CreateControllerFn,
  parseAcceptOfferRequestBody as ParseFn,
} from './offer.controller';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';
import type { Order as OrderModel } from '../models/order.model';

let createAcceptOfferController: typeof CreateControllerFn;
let parseAcceptOfferRequestBody: typeof ParseFn;
let Merchant: typeof MerchantModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;
let Order: typeof OrderModel;

before(async () => {
  const { connectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await connectTestDatabase('offer-controller');

  ({ createAcceptOfferController, parseAcceptOfferRequestBody } = await import('./offer.controller.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ Customer } = await import('../models/customer.model.js'));
  ({ Offer } = await import('../models/offer.model.js'));
  ({ Order } = await import('../models/order.model.js'));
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

async function createCustomer(merchantId: Types.ObjectId, overrides: Record<string, unknown> = {}) {
  return Customer.create({
    merchantId,
    customerRef: `cust-${new Types.ObjectId().toString()}`,
    ...overrides,
  });
}

async function createOffer(merchantId: Types.ObjectId, overrides: Record<string, unknown> = {}) {
  return Offer.create({
    merchantId,
    policyId: new Types.ObjectId(),
    strategy: 'DIRECT',
    lineItems: [
      { productId: new Types.ObjectId(), name: 'Headphones', quantity: 1, unitPrice: 100000, unitCost: 50000 },
    ],
    originalAmount: 100000,
    discountAmount: 0,
    finalAmount: 100000,
    expectedMarginAmount: 50000,
    expectedMarginPercent: 50,
    explanation: 'Test offer.',
    status: 'VALIDATED',
    ...overrides,
  });
}

interface Captured {
  statusCode?: number;
  body?: unknown;
}

function buildRequest(params: Record<string, string>, body: unknown = {}): Request {
  return { params, body } as unknown as Request;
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

test('parseAcceptOfferRequestBody: an empty/missing body is valid (customerId is optional)', () => {
  assert.strictEqual(parseAcceptOfferRequestBody(undefined).ok, true);
  assert.strictEqual(parseAcceptOfferRequestBody({}).ok, true);
});

test('parseAcceptOfferRequestBody: accepts a valid customerId', () => {
  const customerId = new Types.ObjectId().toString();
  const result = parseAcceptOfferRequestBody({ customerId });
  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  assert.strictEqual(result.value.customerId?.toString(), customerId);
});

test('parseAcceptOfferRequestBody: rejects an invalid customerId format', () => {
  assert.strictEqual(parseAcceptOfferRequestBody({ customerId: 'not-an-id' }).ok, false);
});

test('parseAcceptOfferRequestBody: merchantId, amount, lineItems, and other trusted fields are never read', () => {
  const result = parseAcceptOfferRequestBody({
    merchantId: new Types.ObjectId().toString(),
    amount: 1,
    price: 1,
    cost: 1,
    lineItems: [{ productId: 'x' }],
    strategy: 'DIRECT',
    discount: 50,
    orderStatus: 'CONFIRMED',
  });
  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  assert.strictEqual(Object.keys(result.value).length, 0);
});

// --- Controller: end-to-end outcomes ----------------------------------------

test('a valid acceptance returns 201 with the created Order', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: customer._id });
  const controller = createAcceptOfferController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ offerId: offer._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 201);
  const body = captured.body as { success: boolean; data: { order: { id: string; amount: number; orderStatus: string } } };
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.data.order.amount, 100000);
  assert.strictEqual(body.data.order.orderStatus, 'CREATED');

  const stored = await Order.findOne({ offerId: offer._id });
  assert.ok(stored);
});

test('a malformed offerId path param is rejected with 400', async () => {
  const controller = createAcceptOfferController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ offerId: 'not-an-id' }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
});

test('an invalid customerId in the body is rejected with 400 before the service runs', async () => {
  const merchant = await createMerchant();
  const offer = await createOffer(merchant._id);
  const controller = createAcceptOfferController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ offerId: offer._id.toString() }, { customerId: 'not-an-id' }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
  assert.strictEqual(await Order.countDocuments({ offerId: offer._id }), 0);
});

test('a nonexistent Offer returns 404', async () => {
  const controller = createAcceptOfferController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ offerId: new Types.ObjectId().toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 404);
});

test('a DRAFT Offer returns 409', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: customer._id, status: 'DRAFT' });
  const controller = createAcceptOfferController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ offerId: offer._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 409);
});

test('a customerId mismatch returns 403', async () => {
  const merchant = await createMerchant();
  const realCustomer = await createCustomer(merchant._id);
  const otherCustomer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: realCustomer._id });
  const controller = createAcceptOfferController();
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({ offerId: offer._id.toString() }, { customerId: otherCustomer._id.toString() }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 403);
});

test('duplicate acceptance via HTTP returns 200 with the same Order, not a new one', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: customer._id });
  const controller = createAcceptOfferController();

  const first = buildResponse();
  await controller(buildRequest({ offerId: offer._id.toString() }), first.res, () => undefined);
  const second = buildResponse();
  await controller(buildRequest({ offerId: offer._id.toString() }), second.res, () => undefined);

  assert.strictEqual(first.captured.statusCode, 201);
  assert.strictEqual(second.captured.statusCode, 200);
  const firstBody = first.captured.body as { data: { order: { id: string } } };
  const secondBody = second.captured.body as { data: { order: { id: string } } };
  assert.strictEqual(firstBody.data.order.id, secondBody.data.order.id);
  assert.strictEqual(await Order.countDocuments({ offerId: offer._id }), 1);
});

test('the request body cannot override merchantId/amount/lineItems/strategy — Order reflects only the persisted Offer', async () => {
  const realMerchant = await createMerchant();
  const otherMerchant = await createMerchant();
  const customer = await createCustomer(realMerchant._id);
  const offer = await createOffer(realMerchant._id, {
    customerId: customer._id,
    lineItems: [{ productId: new Types.ObjectId(), name: 'Real Item', quantity: 1, unitPrice: 100000, unitCost: 50000 }],
    finalAmount: 100000,
  });
  const controller = createAcceptOfferController();
  const { res, captured } = buildResponse();

  await controller(
    buildRequest(
      { offerId: offer._id.toString() },
      {
        merchantId: otherMerchant._id.toString(),
        amount: 1,
        price: 1,
        cost: 1,
        lineItems: [{ productId: new Types.ObjectId().toString(), name: 'Injected', quantity: 999, unitPrice: 1, unitCost: 1 }],
        strategy: 'DISCOUNT',
        discount: 99,
        orderStatus: 'CONFIRMED',
      },
    ),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 201);
  const stored = await Order.findOne({ offerId: offer._id });
  assert.strictEqual(stored?.merchantId.toString(), realMerchant._id.toString());
  assert.strictEqual(stored?.amount, 100000);
  assert.strictEqual(stored?.lineItems[0].name, 'Real Item');
  assert.strictEqual(stored?.orderStatus, 'CREATED');
});

test('a misconfigured merchant (Offer exists, but no Merchant document) is forwarded to next(), never given a specific message', async () => {
  const phantomMerchantId = new Types.ObjectId(); // deliberately: no Merchant document created for this id
  const customer = await createCustomer(phantomMerchantId);
  const offer = await createOffer(phantomMerchantId, { customerId: customer._id });
  const controller = createAcceptOfferController();
  const { res, captured } = buildResponse();
  let forwardedError: unknown;

  await controller(buildRequest({ offerId: offer._id.toString() }), res, (err) => {
    forwardedError = err;
  });

  assert.ok(forwardedError instanceof Error);
  assert.strictEqual(captured.statusCode, undefined); // the controller never responded itself
  assert.strictEqual(await Order.countDocuments({ offerId: offer._id }), 0);
});
