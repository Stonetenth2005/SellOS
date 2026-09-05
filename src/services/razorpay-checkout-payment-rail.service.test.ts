import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { RazorpayCheckoutPaymentRail as RazorpayCheckoutPaymentRailClass } from './razorpay-checkout-payment-rail.service';
import type { RazorpayOrderProvider } from './razorpay-order-provider.service';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';
import type { Order as OrderModel } from '../models/order.model';
import type { PaymentAuthorization as PaymentAuthorizationModel } from '../models/payment-authorization.model';

let RazorpayCheckoutPaymentRail: typeof RazorpayCheckoutPaymentRailClass;
let Merchant: typeof MerchantModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;
let Order: typeof OrderModel;
let PaymentAuthorization: typeof PaymentAuthorizationModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('razorpay-checkout-payment-rail');

  ({ RazorpayCheckoutPaymentRail } = await import('./razorpay-checkout-payment-rail.service.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ Customer } = await import('../models/customer.model.js'));
  ({ Offer } = await import('../models/offer.model.js'));
  ({ Order } = await import('../models/order.model.js'));
  ({ PaymentAuthorization } = await import('../models/payment-authorization.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

let fakeOrderSequence = 0;
class FakeProvider implements RazorpayOrderProvider {
  public createOrderCallCount = 0;
  async createOrder(request: { amount: number; currency: string }) {
    this.createOrderCallCount += 1;
    fakeOrderSequence += 1;
    return { id: `order_RAIL_${fakeOrderSequence}`, amount: request.amount, currency: request.currency, status: 'created' };
  }
}

async function createFixture() {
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
    lineItems: [{ productId: new Types.ObjectId(), name: 'Widget', quantity: 1, unitPrice: 100000, unitCost: 50000 }],
    originalAmount: 100000,
    discountAmount: 0,
    finalAmount: 100000,
    expectedMarginAmount: 50000,
    expectedMarginPercent: 50,
    explanation: 'Direct sale',
    status: 'ACCEPTED',
  });
  const order = await Order.create({
    merchantId: merchant._id,
    customerId: customer._id,
    offerId: offer._id,
    lineItems: offer.lineItems,
    amount: 100000,
    currency: 'INR',
    orderStatus: 'CREATED',
  });
  const authorization = await PaymentAuthorization.create({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    authorizationId: `auth_rail_test_${new Types.ObjectId().toString()}`,
    agentId: 'sellos-negotiation-agent-v1',
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    status: 'ACTIVE',
    signature: 'irrelevant-for-this-rail',
  });
  return { merchant, order, authorization };
}

test('RazorpayCheckoutPaymentRail.createPayment returns the Razorpay order details for a CREATED Order', async () => {
  const { order, authorization } = await createFixture();
  const provider = new FakeProvider();
  const rail = new RazorpayCheckoutPaymentRail(provider);

  const result = await rail.createPayment(order, authorization);

  assert.ok(result.razorpayOrderId.startsWith('order_RAIL_'));
  assert.strictEqual(result.amount, 100000);
  assert.strictEqual(result.currency, 'INR');
  assert.strictEqual(provider.createOrderCallCount, 1);
});

test('RazorpayCheckoutPaymentRail.createPayment reuses the EXISTING idempotency guarantee — calling twice never calls the provider twice', async () => {
  const { order, authorization } = await createFixture();
  const provider = new FakeProvider();
  const rail = new RazorpayCheckoutPaymentRail(provider);

  const first = await rail.createPayment(order, authorization);
  const second = await rail.createPayment(order, authorization);

  assert.strictEqual(first.razorpayOrderId, second.razorpayOrderId);
  assert.strictEqual(provider.createOrderCallCount, 1, 'the underlying provider must only ever be called once per Order');
});
