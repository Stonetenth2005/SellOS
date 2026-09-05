import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { initiateAgentPayment as InitiateAgentPaymentFn } from './agent-payment.service';
import type { issueAuthorization as IssueAuthorizationFn, resolveAgentAuthorizationSecret as ResolveSecretFn } from './payment-authorization.service';
import type { RazorpayOrderCreationError as RazorpayOrderCreationErrorClass } from './razorpay-order.errors';
import type { PaymentAuthorizationError as PaymentAuthorizationErrorClass } from './payment-authorization.errors';
import type { PaymentRail, PaymentRailResult } from '../types/payment-rail.types';
import type { OrderDocument } from '../models/order.model';
import type { PaymentAuthorizationDocument } from '../models/payment-authorization.model';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';
import type { Order as OrderModel } from '../models/order.model';

let initiateAgentPayment: typeof InitiateAgentPaymentFn;
let issueAuthorization: typeof IssueAuthorizationFn;
let resolveAgentAuthorizationSecret: typeof ResolveSecretFn;
let RazorpayOrderCreationError: typeof RazorpayOrderCreationErrorClass;
let PaymentAuthorizationError: typeof PaymentAuthorizationErrorClass;
let Merchant: typeof MerchantModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;
let Order: typeof OrderModel;

const SECRET = 'test_agent_authorization_secret_for_agent_payment_tests';

before(async () => {
  process.env.AGENT_AUTHORIZATION_SECRET = SECRET;
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('agent-payment-service');

  ({ initiateAgentPayment } = await import('./agent-payment.service.js'));
  ({ issueAuthorization, resolveAgentAuthorizationSecret } = await import('./payment-authorization.service.js'));
  ({ RazorpayOrderCreationError } = await import('./razorpay-order.errors.js'));
  ({ PaymentAuthorizationError } = await import('./payment-authorization.errors.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ Customer } = await import('../models/customer.model.js'));
  ({ Offer } = await import('../models/offer.model.js'));
  ({ Order } = await import('../models/order.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

class FakePaymentRail implements PaymentRail {
  public calls: Array<{ order: OrderDocument; authorization: PaymentAuthorizationDocument }> = [];
  constructor(private readonly result: PaymentRailResult = { razorpayOrderId: 'order_FAKE_RAIL', amount: 100000, currency: 'INR', keyId: 'rzp_test_fake' }) {}
  async createPayment(order: OrderDocument, authorization: PaymentAuthorizationDocument): Promise<PaymentRailResult> {
    this.calls.push({ order, authorization });
    return this.result;
  }
}

async function createFixture(amount = 100000) {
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
    lineItems: [{ productId: new Types.ObjectId(), name: 'Widget', quantity: 1, unitPrice: amount, unitCost: Math.floor(amount / 2) }],
    originalAmount: amount,
    discountAmount: 0,
    finalAmount: amount,
    expectedMarginAmount: Math.floor(amount / 2),
    expectedMarginPercent: 50,
    explanation: 'Direct sale',
    status: 'ACCEPTED',
  });
  const order = await Order.create({
    merchantId: merchant._id,
    customerId: customer._id,
    offerId: offer._id,
    lineItems: offer.lineItems,
    amount,
    currency: 'INR',
    orderStatus: 'CREATED',
  });
  return { merchant, customer, offer, order };
}

async function authorize(merchantId: Types.ObjectId, customerRef: string, maxAmount = 500000) {
  return issueAuthorization({
    merchantId,
    customerRef,
    allowedMerchantIds: [merchantId],
    maxAmount,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
}

test('initiateAgentPayment: a PaymentRail/Razorpay failure propagates without corrupting Order or authorization state', async () => {
  const { merchant, customer, order } = await createFixture(100000);
  await authorize(merchant._id, customer.customerRef);
  const failingRail: PaymentRail = {
    async createPayment() {
      throw new RazorpayOrderCreationError('PROVIDER_ERROR', 'The payment provider is temporarily unavailable. Please try again.', 503);
    },
  };

  await assert.rejects(
    () => initiateAgentPayment({ merchantId: merchant._id, orderId: order._id }, failingRail),
    (err: unknown) => err instanceof RazorpayOrderCreationError && err.reason === 'PROVIDER_ERROR' && err.statusCode === 503,
  );

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CREATED');
  assert.strictEqual(stored?.paymentStatus, 'PENDING');
  assert.strictEqual(stored?.razorpay?.orderId, undefined, 'a failed rail call must never leave a partial razorpay linkage behind');
});

test('initiateAgentPayment: successful authorization calls the rail exactly once and returns its result', async () => {
  const { merchant, customer, order } = await createFixture(100000);
  await authorize(merchant._id, customer.customerRef);
  const rail = new FakePaymentRail();

  const result = await initiateAgentPayment({ merchantId: merchant._id, orderId: order._id }, rail);

  assert.strictEqual(rail.calls.length, 1);
  assert.strictEqual(rail.calls[0].order._id.toString(), order._id.toString());
  assert.strictEqual(result.razorpayOrderId, 'order_FAKE_RAIL');
  assert.strictEqual(result.amount, 100000);
  assert.ok(result.authorizationId.length > 0);
});

test('initiateAgentPayment: unknown Order rejects with ORDER_NOT_FOUND, rail never called', async () => {
  const { merchant } = await createFixture(100000);
  const rail = new FakePaymentRail();

  await assert.rejects(
    () => initiateAgentPayment({ merchantId: merchant._id, orderId: new Types.ObjectId() }, rail),
    (err: unknown) => err instanceof RazorpayOrderCreationError && err.reason === 'ORDER_NOT_FOUND' && err.statusCode === 404,
  );
  assert.strictEqual(rail.calls.length, 0);
});

test('initiateAgentPayment: a non-CREATED (already confirmed) Order rejects with ORDER_NOT_PAYABLE, rail never called', async () => {
  const { merchant, customer, order } = await createFixture(100000);
  await authorize(merchant._id, customer.customerRef);
  order.orderStatus = 'CONFIRMED';
  await order.save();
  const rail = new FakePaymentRail();

  await assert.rejects(
    () => initiateAgentPayment({ merchantId: merchant._id, orderId: order._id }, rail),
    (err: unknown) => err instanceof RazorpayOrderCreationError && err.reason === 'ORDER_NOT_PAYABLE' && err.statusCode === 409,
  );
  assert.strictEqual(rail.calls.length, 0);
});

test('initiateAgentPayment: no authorization on file rejects with AUTHORIZATION_NOT_FOUND, rail never called', async () => {
  const { merchant, order } = await createFixture(100000);
  const rail = new FakePaymentRail();

  await assert.rejects(
    () => initiateAgentPayment({ merchantId: merchant._id, orderId: order._id }, rail),
    (err: unknown) => err instanceof PaymentAuthorizationError && err.reason === 'AUTHORIZATION_NOT_FOUND',
  );
  assert.strictEqual(rail.calls.length, 0);
});

test('initiateAgentPayment: Order amount over the authorization budget rejects with AMOUNT_EXCEEDS_BUDGET, rail never called', async () => {
  const { merchant, customer, order } = await createFixture(100000);
  await authorize(merchant._id, customer.customerRef, 50000); // budget below the Order amount
  const rail = new FakePaymentRail();

  await assert.rejects(
    () => initiateAgentPayment({ merchantId: merchant._id, orderId: order._id }, rail),
    (err: unknown) => err instanceof PaymentAuthorizationError && err.reason === 'AMOUNT_EXCEEDS_BUDGET',
  );
  assert.strictEqual(rail.calls.length, 0);
});

test('initiateAgentPayment: never mutates orderStatus/paymentStatus — the webhook remains sole confirmation authority', async () => {
  const { merchant, customer, order } = await createFixture(100000);
  await authorize(merchant._id, customer.customerRef);
  const rail = new FakePaymentRail();

  await initiateAgentPayment({ merchantId: merchant._id, orderId: order._id }, rail);

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CREATED');
  assert.strictEqual(stored?.paymentStatus, 'PENDING');
});

test('initiateAgentPayment: an extra client-supplied "amount" field on the params object is inert — the rail still receives the persisted Order', async () => {
  const { merchant, customer, order } = await createFixture(100000);
  await authorize(merchant._id, customer.customerRef);
  const rail = new FakePaymentRail();

  const smuggledParams = { merchantId: merchant._id, orderId: order._id, amount: 1 } as unknown as Parameters<typeof initiateAgentPayment>[0];
  await initiateAgentPayment(smuggledParams, rail);

  assert.strictEqual(rail.calls[0].order.amount, 100000, 'the rail must see the real persisted Order amount, not the smuggled value');
});

test('initiateAgentPayment has no amount parameter in its signature (params + rail only)', () => {
  assert.strictEqual(initiateAgentPayment.length, 2);
});

test('resolveAgentAuthorizationSecret is re-exported for reuse (sanity check on the module wiring)', () => {
  assert.strictEqual(typeof resolveAgentAuthorizationSecret, 'function');
});
