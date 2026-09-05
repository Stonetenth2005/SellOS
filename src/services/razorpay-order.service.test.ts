import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { createRazorpayOrderForOrder as CreateFn } from './razorpay-order.service';
import type { RazorpayOrderCreationError as RazorpayOrderCreationErrorClass } from './razorpay-order.errors';
import type { RazorpayOrderProvider } from './razorpay-order-provider.service';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';
import type { Order as OrderModel } from '../models/order.model';

let createRazorpayOrderForOrder: typeof CreateFn;
let RazorpayOrderCreationError: typeof RazorpayOrderCreationErrorClass;
let Merchant: typeof MerchantModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;
let Order: typeof OrderModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('razorpay-order-service');

  ({ createRazorpayOrderForOrder } = await import('./razorpay-order.service.js'));
  ({ RazorpayOrderCreationError } = await import('./razorpay-order.errors.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ Customer } = await import('../models/customer.model.js'));
  ({ Offer } = await import('../models/offer.model.js'));
  ({ Order } = await import('../models/order.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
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

async function createCustomer(merchantId: Types.ObjectId) {
  return Customer.create({ merchantId, customerRef: `cust-${new Types.ObjectId().toString()}` });
}

async function createBusinessOrder(merchantId: Types.ObjectId, overrides: Record<string, unknown> = {}) {
  const customer = await createCustomer(merchantId);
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
  public lastRequest: { amount: number; currency: string; receipt: string } | undefined;
  constructor(private readonly razorpayOrderId = `order_FAKE_${++fakeOrderSequence}`) {}
  async createOrder(request: { amount: number; currency: string; receipt: string }) {
    this.calls += 1;
    this.lastRequest = request;
    return { id: this.razorpayOrderId, amount: request.amount, currency: request.currency, status: 'created' };
  }
}

class RejectingProvider implements RazorpayOrderProvider {
  public calls = 0;
  async createOrder(): Promise<never> {
    this.calls += 1;
    throw new Error('super secret upstream detail xyz123');
  }
}

// --- 1. Valid CREATED Order ---------------------------------------------------

test('1. a valid CREATED Order gets a Razorpay order created and persisted', async () => {
  const merchant = await createMerchant({ currency: 'INR' });
  const order = await createBusinessOrder(merchant._id);
  const provider = new FakeProvider('order_ABC123');

  const result = await createRazorpayOrderForOrder({ orderId: order._id, merchantId: merchant._id }, provider);

  assert.strictEqual(result.alreadyCreated, false);
  assert.strictEqual(result.razorpayOrderId, 'order_ABC123');
  assert.strictEqual(result.amount, 100000);
  assert.strictEqual(result.currency, 'INR');
  assert.strictEqual(provider.calls, 1);
  assert.strictEqual(provider.lastRequest?.amount, 100000);
  assert.strictEqual(provider.lastRequest?.currency, 'INR');
  assert.strictEqual(provider.lastRequest?.receipt, order._id.toString());

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.razorpay?.orderId, 'order_ABC123');
});

// --- 2. Foreign merchant rejected ---------------------------------------------

test('2. an Order belonging to a different merchant is rejected as ORDER_NOT_FOUND', async () => {
  const merchant = await createMerchant();
  const otherMerchant = await createMerchant();
  const foreignOrder = await createBusinessOrder(otherMerchant._id);
  const provider = new FakeProvider();

  await assert.rejects(
    () => createRazorpayOrderForOrder({ orderId: foreignOrder._id, merchantId: merchant._id }, provider),
    (err: unknown) => {
      assert.ok(err instanceof RazorpayOrderCreationError);
      assert.strictEqual(err.reason, 'ORDER_NOT_FOUND');
      assert.strictEqual(err.statusCode, 404);
      return true;
    },
  );
  assert.strictEqual(provider.calls, 0);
});

// --- 3. Nonexistent Order ------------------------------------------------------

test('3. a nonexistent Order is rejected as ORDER_NOT_FOUND', async () => {
  const merchant = await createMerchant();
  const provider = new FakeProvider();

  await assert.rejects(
    () => createRazorpayOrderForOrder({ orderId: new Types.ObjectId(), merchantId: merchant._id }, provider),
    (err: unknown) => err instanceof RazorpayOrderCreationError && err.reason === 'ORDER_NOT_FOUND',
  );
});

// --- 4. Invalid Order state ----------------------------------------------------

test('4a. a CONFIRMED Order is rejected as ORDER_NOT_PAYABLE', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id, { orderStatus: 'CONFIRMED' });
  const provider = new FakeProvider();

  await assert.rejects(
    () => createRazorpayOrderForOrder({ orderId: order._id, merchantId: merchant._id }, provider),
    (err: unknown) => {
      assert.ok(err instanceof RazorpayOrderCreationError);
      assert.strictEqual(err.reason, 'ORDER_NOT_PAYABLE');
      assert.strictEqual(err.statusCode, 409);
      return true;
    },
  );
  assert.strictEqual(provider.calls, 0);
});

test('4b. a CANCELLED Order is rejected as ORDER_NOT_PAYABLE', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id, { orderStatus: 'CANCELLED' });
  const provider = new FakeProvider();

  await assert.rejects(
    () => createRazorpayOrderForOrder({ orderId: order._id, merchantId: merchant._id }, provider),
    (err: unknown) => err instanceof RazorpayOrderCreationError && err.reason === 'ORDER_NOT_PAYABLE',
  );
});

// --- 5. Repeated creation is idempotent ---------------------------------------

test('5. calling twice for the same Order only calls the provider once and returns the same razorpay order id', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id);
  const provider = new FakeProvider('order_ONCE');

  const first = await createRazorpayOrderForOrder({ orderId: order._id, merchantId: merchant._id }, provider);
  const second = await createRazorpayOrderForOrder({ orderId: order._id, merchantId: merchant._id }, provider);

  assert.strictEqual(first.alreadyCreated, false);
  assert.strictEqual(second.alreadyCreated, true);
  assert.strictEqual(second.razorpayOrderId, first.razorpayOrderId);
  assert.strictEqual(provider.calls, 1, 'the provider must not be called a second time');
});

// --- 6. Provider failure does not corrupt the Order ---------------------------

test('6. a provider failure leaves the Order untouched and never leaks the raw error', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id);
  const provider = new RejectingProvider();

  await assert.rejects(
    () => createRazorpayOrderForOrder({ orderId: order._id, merchantId: merchant._id }, provider),
    (err: unknown) => {
      assert.ok(err instanceof RazorpayOrderCreationError);
      assert.strictEqual(err.reason, 'PROVIDER_ERROR');
      assert.strictEqual(err.statusCode, 503);
      assert.ok(!err.message.includes('super secret upstream detail xyz123'));
      return true;
    },
  );

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.razorpay?.orderId, undefined);
  assert.strictEqual(stored?.orderStatus, 'CREATED');
});

// --- Amount/currency sourced from the Order, never recalculated ---------------

test('the amount sent to the provider is the Order\'s own persisted amount, in integer minor units', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id, { amount: 333333 });
  const provider = new FakeProvider();

  await createRazorpayOrderForOrder({ orderId: order._id, merchantId: merchant._id }, provider);

  assert.strictEqual(provider.lastRequest?.amount, 333333);
  assert.ok(Number.isInteger(provider.lastRequest?.amount));
});

// --- No mutation ---------------------------------------------------------------

test('does not mutate its params object', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id);
  const provider = new FakeProvider();
  const params = { orderId: order._id, merchantId: merchant._id };
  const snapshot = JSON.parse(JSON.stringify(params));

  await createRazorpayOrderForOrder(params, provider);

  assert.deepStrictEqual(JSON.parse(JSON.stringify(params)), snapshot);
});
