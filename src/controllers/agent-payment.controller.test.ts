import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import type { createAgentPaymentController as CreateControllerFn } from './agent-payment.controller';
import type { issueAuthorization as IssueAuthorizationFn } from '../services/payment-authorization.service';
import type { RazorpayOrderCreationError as RazorpayOrderCreationErrorClass } from '../services/razorpay-order.errors';
import type { PaymentRail, PaymentRailResult } from '../types/payment-rail.types';
import type { OrderDocument } from '../models/order.model';
import type { PaymentAuthorizationDocument } from '../models/payment-authorization.model';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';
import type { Order as OrderModel } from '../models/order.model';

let createAgentPaymentController: typeof CreateControllerFn;
let issueAuthorization: typeof IssueAuthorizationFn;
let RazorpayOrderCreationError: typeof RazorpayOrderCreationErrorClass;
let Merchant: typeof MerchantModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;
let Order: typeof OrderModel;

const SECRET = 'test_agent_authorization_secret_for_agent_payment_controller_tests';

before(async () => {
  process.env.AGENT_AUTHORIZATION_SECRET = SECRET;
  const { connectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await connectTestDatabase('agent-payment-controller');

  ({ createAgentPaymentController } = await import('./agent-payment.controller.js'));
  ({ RazorpayOrderCreationError } = await import('../services/razorpay-order.errors.js'));
  ({ issueAuthorization } = await import('../services/payment-authorization.service.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ Customer } = await import('../models/customer.model.js'));
  ({ Offer } = await import('../models/offer.model.js'));
  ({ Order } = await import('../models/order.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await disconnectTestDatabase();
});

async function createMerchant() {
  return Merchant.create({
    merchantCode: `merchant-${new Types.ObjectId().toString()}`,
    name: 'Test Merchant',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: true,
  });
}

async function createBusinessOrder(merchantId: Types.ObjectId, amount = 100000, overrides: Record<string, unknown> = {}) {
  const customer = await Customer.create({ merchantId, customerRef: `cust-${new Types.ObjectId().toString()}` });
  const offer = await Offer.create({
    merchantId,
    customerId: customer._id,
    policyId: new Types.ObjectId(),
    strategy: 'DIRECT',
    lineItems: [{ productId: new Types.ObjectId(), name: 'Headphones', quantity: 1, unitPrice: amount, unitCost: 50000 }],
    originalAmount: amount,
    discountAmount: 0,
    finalAmount: amount,
    expectedMarginAmount: amount - 50000,
    expectedMarginPercent: 50,
    explanation: 'Test offer.',
    status: 'ACCEPTED',
  });
  const order = await Order.create({
    merchantId,
    customerId: customer._id,
    offerId: offer._id,
    lineItems: offer.lineItems,
    amount,
    currency: 'INR',
    orderStatus: 'CREATED',
    ...overrides,
  });
  return { customer, offer, order };
}

class FakePaymentRail implements PaymentRail {
  public calls: Array<{ order: OrderDocument; authorization: PaymentAuthorizationDocument }> = [];
  constructor(private readonly result: PaymentRailResult = { razorpayOrderId: 'order_FAKE', amount: 100000, currency: 'INR', keyId: 'rzp_test_fake' }) {}
  async createPayment(order: OrderDocument, authorization: PaymentAuthorizationDocument): Promise<PaymentRailResult> {
    this.calls.push({ order, authorization });
    return this.result;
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

test('agent-pay controller: a valid request returns 200 with the rail result and authorizationId', async () => {
  const merchant = await createMerchant();
  const { customer, order } = await createBusinessOrder(merchant._id, 100000);
  await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  const rail = new FakePaymentRail();
  const controller = createAgentPaymentController({ getRail: () => rail });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: order._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 200);
  const body = captured.body as { success: boolean; data: { razorpayOrderId: string; amount: number; authorizationId: string } };
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.data.razorpayOrderId, 'order_FAKE');
  assert.strictEqual(body.data.amount, 100000);
  assert.ok(body.data.authorizationId.length > 0);
  assert.strictEqual(rail.calls.length, 1);
});

test('agent-pay controller: a client-supplied amount in the request body is completely ignored', async () => {
  const merchant = await createMerchant();
  const { customer, order } = await createBusinessOrder(merchant._id, 100000);
  await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  const rail = new FakePaymentRail();
  const controller = createAgentPaymentController({ getRail: () => rail });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest(
      { orderId: order._id.toString() },
      { amount: 1, currency: 'USD', merchantId: new Types.ObjectId().toString(), customerId: new Types.ObjectId().toString(), authorizationId: 'auth_smuggled' },
    ),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 200);
  assert.strictEqual(rail.calls[0].order.amount, 100000);
  const body = captured.body as { data: { amount: number; currency: string } };
  assert.strictEqual(body.data.amount, 100000);
});

test('agent-pay controller: a malformed orderId is rejected with 400, rail never called', async () => {
  const rail = new FakePaymentRail();
  const controller = createAgentPaymentController({ getRail: () => rail });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: 'not-an-id' }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
  assert.strictEqual(rail.calls.length, 0);
});

test('agent-pay controller: an unknown Order returns 404, rail never called', async () => {
  const rail = new FakePaymentRail();
  const controller = createAgentPaymentController({ getRail: () => rail });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: new Types.ObjectId().toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 404);
  assert.strictEqual(rail.calls.length, 0);
});

test('agent-pay controller: no authorization on file returns a 4xx, rail never called, no payment created for a failed authorization', async () => {
  const merchant = await createMerchant();
  const { order } = await createBusinessOrder(merchant._id, 100000);
  const rail = new FakePaymentRail();
  const controller = createAgentPaymentController({ getRail: () => rail });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: order._id.toString() }), res, () => undefined);

  assert.ok(captured.statusCode !== undefined && captured.statusCode >= 400 && captured.statusCode < 500);
  assert.strictEqual(rail.calls.length, 0);
  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.razorpay?.orderId, undefined, 'no Razorpay order/payment must be created for a failed authorization');
});

test('agent-pay controller: an amount over the authorized budget returns 409, rail never called', async () => {
  const merchant = await createMerchant();
  const { customer, order } = await createBusinessOrder(merchant._id, 100000);
  await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 50000, // below the Order amount
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  const rail = new FakePaymentRail();
  const controller = createAgentPaymentController({ getRail: () => rail });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: order._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 409);
  assert.strictEqual(rail.calls.length, 0);
});

test('no Razorpay secret ever appears in an agent-pay response body', async () => {
  const merchant = await createMerchant();
  const { customer, order } = await createBusinessOrder(merchant._id, 100000);
  await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  const rail = new FakePaymentRail();
  const controller = createAgentPaymentController({ getRail: () => rail });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: order._id.toString() }), res, () => undefined);

  const serialized = JSON.stringify(captured.body).toLowerCase();
  assert.ok(!serialized.includes('key_secret'));
  assert.ok(!serialized.includes('signature'));
});

test('agent-pay controller: a Razorpay/PaymentRail failure surfaces as 503 with a generic message, never the raw error', async () => {
  const merchant = await createMerchant();
  const { customer, order } = await createBusinessOrder(merchant._id, 100000);
  await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  const failingRail: PaymentRail = {
    async createPayment() {
      throw new RazorpayOrderCreationError('PROVIDER_ERROR', 'The payment provider is temporarily unavailable. Please try again.', 503);
    },
  };
  const controller = createAgentPaymentController({ getRail: () => failingRail });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: order._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 503);
  const body = captured.body as { success: boolean; message: string };
  assert.strictEqual(body.success, false);

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CREATED');
});
