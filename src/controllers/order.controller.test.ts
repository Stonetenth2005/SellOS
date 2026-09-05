import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import type { createGetOrderController as CreateControllerFn } from './order.controller';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';
import type { Order as OrderModel } from '../models/order.model';

let createGetOrderController: typeof CreateControllerFn;
let Merchant: typeof MerchantModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;
let Order: typeof OrderModel;

before(async () => {
  const { connectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await connectTestDatabase('order-controller');

  ({ createGetOrderController } = await import('./order.controller.js'));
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

interface Captured {
  statusCode?: number;
  body?: unknown;
}

function buildRequest(params: Record<string, string>): Request {
  return { params } as unknown as Request;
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

test('a valid request returns 200 with the order status', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id, { orderStatus: 'CONFIRMED', paymentStatus: 'CAPTURED', razorpay: { orderId: 'order_ABC' } });
  const controller = createGetOrderController({ resolveMerchantId: () => merchant._id });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: order._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 200);
  const body = captured.body as { success: boolean; data: { orderStatus: string; paymentStatus: string; razorpayOrderId: string } };
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.data.orderStatus, 'CONFIRMED');
  assert.strictEqual(body.data.paymentStatus, 'CAPTURED');
  assert.strictEqual(body.data.razorpayOrderId, 'order_ABC');
});

test('a malformed orderId is rejected with 400', async () => {
  const controller = createGetOrderController({ resolveMerchantId: () => new Types.ObjectId() });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: 'not-an-id' }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
});

test('a nonexistent order returns 404', async () => {
  const controller = createGetOrderController({ resolveMerchantId: () => new Types.ObjectId() });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: new Types.ObjectId().toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 404);
});

test('an order belonging to a different merchant returns 404, not its data', async () => {
  const realMerchant = await createMerchant();
  const otherMerchant = await createMerchant();
  const foreignOrder = await createBusinessOrder(otherMerchant._id);
  const controller = createGetOrderController({ resolveMerchantId: () => realMerchant._id });
  const { res, captured } = buildResponse();

  await controller(buildRequest({ orderId: foreignOrder._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 404);
});
