import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { getOrderForMerchant as GetFn } from './order-lookup.service';
import type { OrderLookupError as OrderLookupErrorClass } from './order-lookup.errors';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';
import type { Order as OrderModel } from '../models/order.model';

let getOrderForMerchant: typeof GetFn;
let OrderLookupError: typeof OrderLookupErrorClass;
let Merchant: typeof MerchantModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;
let Order: typeof OrderModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('order-lookup-service');

  ({ getOrderForMerchant } = await import('./order-lookup.service.js'));
  ({ OrderLookupError } = await import('./order-lookup.errors.js'));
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

test('returns the Order when it belongs to the given merchant', async () => {
  const merchant = await createMerchant();
  const order = await createBusinessOrder(merchant._id, { razorpay: { orderId: 'order_ABC' } });

  const result = await getOrderForMerchant({ orderId: order._id, merchantId: merchant._id });

  assert.strictEqual(result._id.toString(), order._id.toString());
  assert.strictEqual(result.razorpay?.orderId, 'order_ABC');
});

test('throws OrderLookupError for a nonexistent Order', async () => {
  const merchant = await createMerchant();

  await assert.rejects(
    () => getOrderForMerchant({ orderId: new Types.ObjectId(), merchantId: merchant._id }),
    (err: unknown) => {
      assert.ok(err instanceof OrderLookupError);
      assert.strictEqual(err.reason, 'ORDER_NOT_FOUND');
      assert.strictEqual(err.statusCode, 404);
      return true;
    },
  );
});

test('throws OrderLookupError for an Order belonging to a different merchant (never revealed)', async () => {
  const merchant = await createMerchant();
  const otherMerchant = await createMerchant();
  const foreignOrder = await createBusinessOrder(otherMerchant._id);

  await assert.rejects(
    () => getOrderForMerchant({ orderId: foreignOrder._id, merchantId: merchant._id }),
    OrderLookupError,
  );
});
