import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import type { createInitiatePaymentController as CreateControllerFn } from './razorpay-order.controller';
import type { RazorpayOrderProvider } from '../services/razorpay-order-provider.service';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';
import type { Order as OrderModel } from '../models/order.model';

let createInitiatePaymentController: typeof CreateControllerFn;
let Merchant: typeof MerchantModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;
let Order: typeof OrderModel;

before(async () => {
  const { connectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await connectTestDatabase('razorpay-order-controller');

  ({ createInitiatePaymentController } = await import('./razorpay-order.controller.js'));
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

async function createBusinessOrder(merchantId: Types.ObjectId, overrides: Record<string, unknown> = {}) {
  const customer = await Customer.create({ merchantId, customerRef: `cust-${new Types.ObjectId().toString()}` });
  const offer = await Offer.create({
    merchantId,
    customerId: customer._id,
    policyId: new Types.ObjectId(),
    strategy: 'DIRECT',
    lineItems: [{ productId: new Types.ObjectId(), name: 'Headphones', quantity: 1, unitPrice: 100000, unitCost: 50000 }],
    originalAmount: 100000,
    discountAmount: 0,
    finalAmount: 100000,
    expectedMarginAmount: 50000,
    expectedMarginPercent: 50,
    explanation: 'Test offer.',
    status: 'ACCEPTED',
  });

  return Order.create({
    merchantId,
    customerId: customer._id,
    offerId: offer._id,
    lineItems: offer.lineItems,
    amount: 100000,
    currency: 'INR',
    orderStatus: 'CREATED',
    ...overrides,
  });
}

let fakeOrderSequence = 0;
class FakeProvider implements RazorpayOrderProvider {
  public calls = 0;
  constructor(private readonly razorpayOrderId = `order_FAKE_${++fakeOrderSequence}`) {}
  async createOrder(request: { amount: number; currency: string; receipt: string }) {
    this.calls += 1;
    return { id: this.razorpayOrderId, amount: request.amount, currency: request.currency, status: 'created' };
  }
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

test('a valid request returns 201 with the razorpay order id and amount', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id);
  const provider = new FakeProvider('order_XYZ');
  const controller = createInitiatePaymentController({ resolveMerchantId: () => merchant._id, getProvider: () => provider });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: order._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 201);
  const body = captured.body as { success: boolean; data: { razorpayOrderId: string; amount: number; currency: string } };
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.data.razorpayOrderId, 'order_XYZ');
  assert.strictEqual(body.data.amount, 100000);
  assert.strictEqual(body.data.currency, 'INR');
});

test('a malformed orderId path param is rejected with 400', async () => {
  const controller = createInitiatePaymentController({
    resolveMerchantId: () => new Types.ObjectId(),
    getProvider: () => new FakeProvider(),
  });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: 'not-an-id' }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
});

test('a foreign Order returns 404', async () => {
  const merchant = await createMerchant();
  const otherMerchant = await createMerchant();
  const foreignOrder = await createBusinessOrder(otherMerchant._id);
  const provider = new FakeProvider();
  const controller = createInitiatePaymentController({ resolveMerchantId: () => merchant._id, getProvider: () => provider });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: foreignOrder._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 404);
  assert.strictEqual(provider.calls, 0);
});

test('an already-CONFIRMED Order returns 409', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id, { orderStatus: 'CONFIRMED' });
  const provider = new FakeProvider();
  const controller = createInitiatePaymentController({ resolveMerchantId: () => merchant._id, getProvider: () => provider });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: order._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 409);
});

test('a provider failure returns 503 with a generic message, never the raw error', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id);
  const failingProvider: RazorpayOrderProvider = {
    async createOrder() {
      throw new Error('super secret upstream detail xyz123');
    },
  };
  const controller = createInitiatePaymentController({
    resolveMerchantId: () => merchant._id,
    getProvider: () => failingProvider,
  });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: order._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 503);
  const body = captured.body as { success: boolean; message: string };
  assert.strictEqual(body.success, false);
  assert.ok(!body.message.includes('super secret upstream detail xyz123'));
  assert.ok(!JSON.stringify(body).toLowerCase().includes('key_secret'));
});

test('the request body cannot override amount/merchant/order values', async () => {
  const realMerchant = await createMerchant();
  const otherMerchant = await createMerchant();
  const order = await createBusinessOrder(realMerchant._id, { amount: 100000 });
  const provider = new FakeProvider('order_REAL');
  const controller = createInitiatePaymentController({ resolveMerchantId: () => realMerchant._id, getProvider: () => provider });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest(
      { orderId: order._id.toString() },
      { merchantId: otherMerchant._id.toString(), amount: 1, currency: 'USD', orderId: new Types.ObjectId().toString() },
    ),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 201);
  const body = captured.body as { data: { amount: number; currency: string } };
  assert.strictEqual(body.data.amount, 100000);
  assert.strictEqual(body.data.currency, 'INR');
  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.merchantId.toString(), realMerchant._id.toString());
});

test('duplicate initiation via HTTP returns 200 with the same razorpay order id', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id);
  const provider = new FakeProvider('order_DUP');
  const controller = createInitiatePaymentController({ resolveMerchantId: () => merchant._id, getProvider: () => provider });

  const first = buildResponse();
  await controller(buildRequest({ orderId: order._id.toString() }), first.res, () => undefined);
  const second = buildResponse();
  await controller(buildRequest({ orderId: order._id.toString() }), second.res, () => undefined);

  assert.strictEqual(first.captured.statusCode, 201);
  assert.strictEqual(second.captured.statusCode, 200);
  assert.strictEqual(provider.calls, 1);
});

test('no Razorpay secret credential ever appears in a response body', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id);
  const provider = new FakeProvider();
  const controller = createInitiatePaymentController({ resolveMerchantId: () => merchant._id, getProvider: () => provider });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: order._id.toString() }), res, () => undefined);

  const serialized = JSON.stringify(captured.body).toLowerCase();
  assert.ok(!serialized.includes('key_secret'));
  assert.ok(!serialized.includes('secret'));
});
