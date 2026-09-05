import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { acceptOffer as AcceptOfferFn } from './offer-acceptance.service';
import type { createRazorpayOrderForOrder as CreateRazorpayOrderFn } from './razorpay-order.service';
import type { RazorpayOrderProvider } from './razorpay-order-provider.service';
import type { processRazorpayWebhookEvent as ProcessWebhookFn } from './razorpay-webhook.service';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';
import type { Order as OrderModel } from '../models/order.model';
import type { Payment as PaymentModel } from '../models/payment.model';

/**
 * Proves the NEW Offer→Order→Razorpay pieces (Step 2/Step 3) hand off
 * correctly into the EXISTING, unmodified webhook flow
 * (razorpay-webhook.service.ts / order.service.ts / payment.service.ts) —
 * not a re-test of webhook internals, which razorpay-webhook.service.test.ts
 * already covers exhaustively and unchanged. Uses a fake RazorpayOrderProvider
 * throughout — no real network call.
 */

let acceptOffer: typeof AcceptOfferFn;
let createRazorpayOrderForOrder: typeof CreateRazorpayOrderFn;
let processRazorpayWebhookEvent: typeof ProcessWebhookFn;
let Merchant: typeof MerchantModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;
let Order: typeof OrderModel;
let Payment: typeof PaymentModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('purchase-flow-integration');

  ({ acceptOffer } = await import('./offer-acceptance.service.js'));
  ({ createRazorpayOrderForOrder } = await import('./razorpay-order.service.js'));
  ({ processRazorpayWebhookEvent } = await import('./razorpay-webhook.service.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ Customer } = await import('../models/customer.model.js'));
  ({ Offer } = await import('../models/offer.model.js'));
  ({ Order } = await import('../models/order.model.js'));
  ({ Payment } = await import('../models/payment.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

let fakeOrderSequence = 0;
class FakeProvider implements RazorpayOrderProvider {
  constructor(private readonly razorpayOrderId = `order_FLOW_${++fakeOrderSequence}`) {}
  async createOrder(request: { amount: number; currency: string }) {
    return { id: this.razorpayOrderId, amount: request.amount, currency: request.currency, status: 'created' };
  }
}

async function createValidatedOffer(overrides: Record<string, unknown> = {}) {
  const merchant = await Merchant.create({
    merchantCode: `merchant-${new Types.ObjectId().toString()}`,
    name: 'Test Merchant',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: true,
  });
  const customer = await Customer.create({ merchantId: merchant._id, customerRef: `cust-${new Types.ObjectId().toString()}` });
  const offer = await Offer.create({
    merchantId: merchant._id,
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
    status: 'VALIDATED',
    ...overrides,
  });
  return { merchant, customer, offer };
}

function paymentCapturedBody(razorpayOrderId: string, paymentId: string): string {
  return JSON.stringify({
    entity: 'event',
    event: 'payment.captured',
    contains: ['payment'],
    payload: {
      payment: {
        entity: {
          id: paymentId,
          entity: 'payment',
          amount: 100000,
          currency: 'INR',
          status: 'captured',
          order_id: razorpayOrderId,
          method: 'card',
          captured: true,
          error_code: null,
          error_description: null,
          created_at: 1700000000,
        },
      },
    },
    created_at: 1700000006,
  });
}

function orderPaidBody(razorpayOrderId: string, paymentId: string): string {
  return JSON.stringify({
    entity: 'event',
    event: 'order.paid',
    contains: ['order', 'payment'],
    payload: {
      order: { entity: { id: razorpayOrderId, amount: 100000, currency: 'INR', status: 'paid', created_at: 1700000000 } },
      payment: {
        entity: {
          id: paymentId,
          entity: 'payment',
          amount: 100000,
          currency: 'INR',
          status: 'captured',
          order_id: razorpayOrderId,
          method: 'card',
          captured: true,
          error_code: null,
          error_description: null,
          created_at: 1700000000,
        },
      },
    },
    created_at: 1700000007,
  });
}

// --- Full happy path: Offer -> Order -> Razorpay Order -> webhooks -> CONFIRMED --

test('Offer -> Order -> Razorpay Order -> payment.captured -> order.paid confirms the Business Order', async () => {
  const { merchant, offer } = await createValidatedOffer();

  const { order } = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });
  assert.strictEqual(order.orderStatus, 'CREATED');

  const { razorpayOrderId } = await createRazorpayOrderForOrder(
    { orderId: order._id, merchantId: merchant._id },
    new FakeProvider(),
  );

  const paymentId = `pay_FLOW_${new Types.ObjectId().toString()}`;
  await processRazorpayWebhookEvent(Buffer.from(paymentCapturedBody(razorpayOrderId, paymentId)));
  await processRazorpayWebhookEvent(Buffer.from(orderPaidBody(razorpayOrderId, paymentId)));

  const confirmedOrder = await Order.findById(order._id);
  assert.strictEqual(confirmedOrder?.orderStatus, 'CONFIRMED');
  assert.strictEqual(confirmedOrder?.paymentStatus, 'CAPTURED');

  const payment = await Payment.findOne({ razorpayPaymentId: paymentId });
  assert.ok(payment);
  assert.strictEqual(payment?.orderId.toString(), order._id.toString());
  assert.strictEqual(payment?.status, 'CAPTURED');
  assert.strictEqual(payment?.amount, 100000);
});

// --- Duplicate delivery remains idempotent -----------------------------------

test('a duplicate order.paid delivery remains idempotent — no duplicate Payment, Order stays CONFIRMED', async () => {
  const { merchant, offer } = await createValidatedOffer();
  const { order } = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });
  const { razorpayOrderId } = await createRazorpayOrderForOrder(
    { orderId: order._id, merchantId: merchant._id },
    new FakeProvider(),
  );
  const paymentId = `pay_DUP_${new Types.ObjectId().toString()}`;

  await processRazorpayWebhookEvent(Buffer.from(orderPaidBody(razorpayOrderId, paymentId)));
  await processRazorpayWebhookEvent(Buffer.from(orderPaidBody(razorpayOrderId, paymentId)));

  const confirmedOrder = await Order.findById(order._id);
  assert.strictEqual(confirmedOrder?.orderStatus, 'CONFIRMED');
  assert.strictEqual(await Payment.countDocuments({ razorpayPaymentId: paymentId }), 1);
});

// --- Out-of-order: order.paid arrives without a prior payment.captured ------

test('order.paid alone (no separate payment.captured) still confirms the Order and records the Payment', async () => {
  const { merchant, offer } = await createValidatedOffer();
  const { order } = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });
  const { razorpayOrderId } = await createRazorpayOrderForOrder(
    { orderId: order._id, merchantId: merchant._id },
    new FakeProvider(),
  );
  const paymentId = `pay_OOO_${new Types.ObjectId().toString()}`;

  await processRazorpayWebhookEvent(Buffer.from(orderPaidBody(razorpayOrderId, paymentId)));

  const confirmedOrder = await Order.findById(order._id);
  assert.strictEqual(confirmedOrder?.orderStatus, 'CONFIRMED');
  const payment = await Payment.findOne({ razorpayPaymentId: paymentId });
  assert.strictEqual(payment?.status, 'CAPTURED');
});

// --- Invalid/missing Razorpay order mapping ----------------------------------

test('a webhook referencing an unknown Razorpay order id is rejected, not silently accepted', async () => {
  const { WebhookProcessingError } = await import('./webhook.errors.js');

  await assert.rejects(
    () => processRazorpayWebhookEvent(Buffer.from(orderPaidBody('order_DOES_NOT_EXIST', 'pay_UNKNOWN'))),
    (err: unknown) => err instanceof WebhookProcessingError && err.statusCode === 404,
  );
});
