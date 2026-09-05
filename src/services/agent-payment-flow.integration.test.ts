import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { acceptOffer as AcceptOfferFn } from './offer-acceptance.service';
import type { initiateAgentPayment as InitiateAgentPaymentFn } from './agent-payment.service';
import type { issueAuthorization as IssueAuthorizationFn } from './payment-authorization.service';
import type { processRazorpayWebhookEvent as ProcessWebhookFn } from './razorpay-webhook.service';
import type { RazorpayOrderProvider } from './razorpay-order-provider.service';
import type { RazorpayCheckoutPaymentRail as RazorpayCheckoutPaymentRailClass } from './razorpay-checkout-payment-rail.service';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';
import type { Order as OrderModel } from '../models/order.model';
import type { Payment as PaymentModel } from '../models/payment.model';

/**
 * Proves the full agentic payment path end-to-end against the EXISTING,
 * unmodified webhook flow (razorpay-webhook.service.ts / order.service.ts /
 * payment.service.ts) — mirrors purchase-flow.integration.test.ts's own
 * structure exactly, and additionally proves the human Checkout path
 * (already covered by that file) keeps working unmodified alongside this one.
 * Uses a fake RazorpayOrderProvider throughout — no real network call.
 */

let acceptOffer: typeof AcceptOfferFn;
let initiateAgentPayment: typeof InitiateAgentPaymentFn;
let issueAuthorization: typeof IssueAuthorizationFn;
let processRazorpayWebhookEvent: typeof ProcessWebhookFn;
let RazorpayCheckoutPaymentRail: typeof RazorpayCheckoutPaymentRailClass;
let Merchant: typeof MerchantModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;
let Order: typeof OrderModel;
let Payment: typeof PaymentModel;

const SECRET = 'test_agent_authorization_secret_for_agent_payment_flow_integration';

before(async () => {
  process.env.AGENT_AUTHORIZATION_SECRET = SECRET;
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('agent-payment-flow-integration');

  ({ acceptOffer } = await import('./offer-acceptance.service.js'));
  ({ initiateAgentPayment } = await import('./agent-payment.service.js'));
  ({ issueAuthorization } = await import('./payment-authorization.service.js'));
  ({ processRazorpayWebhookEvent } = await import('./razorpay-webhook.service.js'));
  ({ RazorpayCheckoutPaymentRail } = await import('./razorpay-checkout-payment-rail.service.js'));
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
  public createOrderCallCount = 0;
  constructor(private readonly razorpayOrderId = `order_AGENTIC_${++fakeOrderSequence}`) {}
  async createOrder(request: { amount: number; currency: string }) {
    this.createOrderCallCount += 1;
    return { id: this.razorpayOrderId, amount: request.amount, currency: request.currency, status: 'created' };
  }
}

async function createMerchant() {
  return Merchant.create({
    merchantCode: `merchant-${new Types.ObjectId().toString()}`,
    name: 'Test Merchant',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: true,
  });
}

async function createValidatedOffer(merchantId: Types.ObjectId, customerId: Types.ObjectId, amount = 100000) {
  return Offer.create({
    merchantId,
    customerId,
    policyId: new Types.ObjectId(),
    strategy: 'DIRECT',
    lineItems: [{ productId: new Types.ObjectId(), name: 'Headphones', quantity: 1, unitPrice: amount, unitCost: 50000 }],
    originalAmount: amount,
    discountAmount: 0,
    finalAmount: amount,
    expectedMarginAmount: amount - 50000,
    expectedMarginPercent: 50,
    explanation: 'Test offer.',
    status: 'VALIDATED',
  });
}

function paymentCapturedBody(razorpayOrderId: string, paymentId: string, amount: number): string {
  return JSON.stringify({
    entity: 'event',
    event: 'payment.captured',
    contains: ['payment'],
    payload: {
      payment: {
        entity: {
          id: paymentId,
          entity: 'payment',
          amount,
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

function orderPaidBody(razorpayOrderId: string, paymentId: string, amount: number): string {
  return JSON.stringify({
    entity: 'event',
    event: 'order.paid',
    contains: ['order', 'payment'],
    payload: {
      order: { entity: { id: razorpayOrderId, amount, currency: 'INR', status: 'paid', created_at: 1700000000 } },
      payment: {
        entity: {
          id: paymentId,
          entity: 'payment',
          amount,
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

// --- Full agentic happy path ---------------------------------------------------

test('authorization -> negotiated Order -> agent-pay -> webhook confirms the Order CONFIRMED', async () => {
  const merchant = await createMerchant();
  const customer = await Customer.create({ merchantId: merchant._id, customerRef: `cust-${new Types.ObjectId().toString()}` });
  await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });

  const offer = await createValidatedOffer(merchant._id, customer._id, 100000);
  const { order } = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });
  assert.strictEqual(order.orderStatus, 'CREATED');

  const provider = new FakeProvider();
  const rail = new RazorpayCheckoutPaymentRail(provider);
  const result = await initiateAgentPayment({ orderId: order._id, merchantId: merchant._id }, rail);

  assert.strictEqual(provider.createOrderCallCount, 1);

  // Not confirmed yet — only the webhook can do that.
  const afterAgentPay = await Order.findById(order._id);
  assert.strictEqual(afterAgentPay?.orderStatus, 'CREATED');

  const paymentId = `pay_AGENTIC_${new Types.ObjectId().toString()}`;
  await processRazorpayWebhookEvent(Buffer.from(paymentCapturedBody(result.razorpayOrderId, paymentId, 100000)));
  await processRazorpayWebhookEvent(Buffer.from(orderPaidBody(result.razorpayOrderId, paymentId, 100000)));

  const confirmed = await Order.findById(order._id);
  assert.strictEqual(confirmed?.orderStatus, 'CONFIRMED');
  assert.strictEqual(confirmed?.paymentStatus, 'CAPTURED');

  const payment = await Payment.findOne({ razorpayPaymentId: paymentId });
  assert.ok(payment);
  assert.strictEqual(payment?.orderId.toString(), order._id.toString());
  assert.strictEqual(payment?.status, 'CAPTURED');
});

// --- Repeating agent-pay does not double-charge ------------------------------

test('repeating agent-pay for the same Order reuses the same Razorpay order — no double charge', async () => {
  const merchant = await createMerchant();
  const customer = await Customer.create({ merchantId: merchant._id, customerRef: `cust-${new Types.ObjectId().toString()}` });
  await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  const offer = await createValidatedOffer(merchant._id, customer._id, 100000);
  const { order } = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });

  const provider = new FakeProvider();
  const rail = new RazorpayCheckoutPaymentRail(provider);

  const first = await initiateAgentPayment({ orderId: order._id, merchantId: merchant._id }, rail);
  const second = await initiateAgentPayment({ orderId: order._id, merchantId: merchant._id }, rail);

  assert.strictEqual(first.razorpayOrderId, second.razorpayOrderId);
  assert.strictEqual(provider.createOrderCallCount, 1, 'the Razorpay provider must only ever be called once for this Order');

  const paymentId = `pay_REPEAT_${new Types.ObjectId().toString()}`;
  await processRazorpayWebhookEvent(Buffer.from(orderPaidBody(first.razorpayOrderId, paymentId, 100000)));

  const confirmed = await Order.findById(order._id);
  assert.strictEqual(confirmed?.orderStatus, 'CONFIRMED');
  assert.strictEqual(await Payment.countDocuments({ orderId: order._id }), 1);

  // A further call after confirmation is rejected (ORDER_NOT_PAYABLE), not a
  // fresh charge — the Order is no longer CREATED.
  const { RazorpayOrderCreationError } = await import('./razorpay-order.errors.js');
  await assert.rejects(
    () => initiateAgentPayment({ orderId: order._id, merchantId: merchant._id }, rail),
    (err: unknown) => err instanceof RazorpayOrderCreationError && err.reason === 'ORDER_NOT_PAYABLE',
  );
  assert.strictEqual(provider.createOrderCallCount, 1);
});

// --- Human Checkout path remains unaffected, side-by-side with agentic -------

test('the human Checkout path (createRazorpayOrderForOrder directly) still works for a different Order, unaffected by the agentic path', async () => {
  const merchant = await createMerchant();
  const customer = await Customer.create({ merchantId: merchant._id, customerRef: `cust-${new Types.ObjectId().toString()}` });
  const offer = await createValidatedOffer(merchant._id, customer._id, 200000);
  const { order } = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });

  // No PaymentAuthorization issued at all — the human path must not require one.
  const { createRazorpayOrderForOrder } = await import('./razorpay-order.service.js');
  const provider = new FakeProvider();
  const { razorpayOrderId } = await createRazorpayOrderForOrder({ orderId: order._id, merchantId: merchant._id }, provider);

  const paymentId = `pay_HUMAN_${new Types.ObjectId().toString()}`;
  await processRazorpayWebhookEvent(Buffer.from(orderPaidBody(razorpayOrderId, paymentId, 200000)));

  const confirmed = await Order.findById(order._id);
  assert.strictEqual(confirmed?.orderStatus, 'CONFIRMED');
});
