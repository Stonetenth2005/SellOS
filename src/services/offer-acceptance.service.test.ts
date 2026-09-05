import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { acceptOffer as AcceptOfferFn } from './offer-acceptance.service';
import type { OfferAcceptanceError as OfferAcceptanceErrorClass } from './offer-acceptance.errors';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';
import type { Order as OrderModel } from '../models/order.model';

let acceptOffer: typeof AcceptOfferFn;
let OfferAcceptanceError: typeof OfferAcceptanceErrorClass;
let Merchant: typeof MerchantModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;
let Order: typeof OrderModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('offer-acceptance-service');

  ({ acceptOffer } = await import('./offer-acceptance.service.js'));
  ({ OfferAcceptanceError } = await import('./offer-acceptance.errors.js'));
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

async function createCustomer(merchantId: Types.ObjectId, overrides: Record<string, unknown> = {}) {
  return Customer.create({
    merchantId,
    customerRef: `cust-${new Types.ObjectId().toString()}`,
    ...overrides,
  });
}

async function createOffer(
  merchantId: Types.ObjectId,
  overrides: Record<string, unknown> = {},
) {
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

// --- 1. Valid VALIDATED Offer -> Order created ------------------------------

test('1. a VALIDATED Offer belonging to the merchant is accepted and creates an Order', async () => {
  const merchant = await createMerchant({ currency: 'INR' });
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: customer._id });

  const result = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });

  assert.strictEqual(result.alreadyAccepted, false);
  assert.strictEqual(result.order.merchantId.toString(), merchant._id.toString());
  assert.strictEqual(result.order.customerId.toString(), customer._id.toString());
  assert.strictEqual(result.order.offerId.toString(), offer._id.toString());
  assert.strictEqual(result.order.amount, 100000);
  assert.strictEqual(result.order.currency, 'INR');
  assert.strictEqual(result.order.orderStatus, 'CREATED');
  assert.strictEqual(result.order.paymentStatus, 'PENDING');

  const storedOffer = await Offer.findById(offer._id);
  assert.strictEqual(storedOffer?.status, 'ACCEPTED');
});

// --- 2. DRAFT Offer rejected -------------------------------------------------

test('2. a DRAFT Offer is rejected with OFFER_NOT_ACCEPTABLE, no Order created', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: customer._id, status: 'DRAFT' });

  await assert.rejects(
    () => acceptOffer({ offerId: offer._id, merchantId: merchant._id }),
    (err: unknown) => {
      assert.ok(err instanceof OfferAcceptanceError);
      assert.strictEqual(err.reason, 'OFFER_NOT_ACCEPTABLE');
      assert.strictEqual(err.statusCode, 409);
      return true;
    },
  );
  assert.strictEqual(await Order.countDocuments({ offerId: offer._id }), 0);
});

// --- 3. Nonexistent Offer -----------------------------------------------------

test('3. a nonexistent Offer is rejected with OFFER_NOT_FOUND', async () => {
  const merchant = await createMerchant();

  await assert.rejects(
    () => acceptOffer({ offerId: new Types.ObjectId(), merchantId: merchant._id }),
    (err: unknown) => {
      assert.ok(err instanceof OfferAcceptanceError);
      assert.strictEqual(err.reason, 'OFFER_NOT_FOUND');
      assert.strictEqual(err.statusCode, 404);
      return true;
    },
  );
});

// --- 4. Foreign merchant Offer rejected --------------------------------------

test('4. an Offer belonging to a different merchant is rejected as OFFER_NOT_FOUND (never revealed)', async () => {
  const merchant = await createMerchant();
  const otherMerchant = await createMerchant();
  const customer = await createCustomer(otherMerchant._id);
  const foreignOffer = await createOffer(otherMerchant._id, { customerId: customer._id });

  await assert.rejects(
    () => acceptOffer({ offerId: foreignOffer._id, merchantId: merchant._id }),
    (err: unknown) => {
      assert.ok(err instanceof OfferAcceptanceError);
      assert.strictEqual(err.reason, 'OFFER_NOT_FOUND');
      return true;
    },
  );
  assert.strictEqual(await Order.countDocuments({ offerId: foreignOffer._id }), 0);
  const stored = await Offer.findById(foreignOffer._id);
  assert.strictEqual(stored?.status, 'VALIDATED'); // untouched
});

// --- 5. Customer mismatch rejected -------------------------------------------

test('5. a supplied customerId that does not match the Offer\'s own customer is rejected', async () => {
  const merchant = await createMerchant();
  const realCustomer = await createCustomer(merchant._id);
  const otherCustomer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: realCustomer._id });

  await assert.rejects(
    () => acceptOffer({ offerId: offer._id, merchantId: merchant._id, customerId: otherCustomer._id }),
    (err: unknown) => {
      assert.ok(err instanceof OfferAcceptanceError);
      assert.strictEqual(err.reason, 'CUSTOMER_MISMATCH');
      assert.strictEqual(err.statusCode, 403);
      return true;
    },
  );
  assert.strictEqual(await Order.countDocuments({ offerId: offer._id }), 0);
});

test('5b. supplying the Offer\'s own correct customerId succeeds', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: customer._id });

  const result = await acceptOffer({ offerId: offer._id, merchantId: merchant._id, customerId: customer._id });

  assert.strictEqual(result.alreadyAccepted, false);
});

// --- 6. Customer-less Offer behavior -----------------------------------------

test('6. an Offer with no customerId cannot become an Order (Order.customerId is required)', async () => {
  const merchant = await createMerchant();
  const offer = await createOffer(merchant._id); // no customerId

  await assert.rejects(
    () => acceptOffer({ offerId: offer._id, merchantId: merchant._id }),
    (err: unknown) => {
      assert.ok(err instanceof OfferAcceptanceError);
      assert.strictEqual(err.reason, 'OFFER_HAS_NO_CUSTOMER');
      assert.strictEqual(err.statusCode, 422);
      return true;
    },
  );
  assert.strictEqual(await Order.countDocuments({ offerId: offer._id }), 0);

  const stored = await Offer.findById(offer._id);
  assert.strictEqual(stored?.status, 'VALIDATED'); // not silently flipped to ACCEPTED
});

test('6b. a client-supplied customerId cannot be used to newly attach a customer to a customer-less Offer', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id); // no customerId

  // Even though `customer` genuinely belongs to this merchant, the Offer
  // itself was never associated with any customer — supplying one at
  // acceptance time must not silently attach it. (The Offer has no
  // customerId, so this is reported as CUSTOMER_MISMATCH — any supplied
  // customerId "mismatches" a nonexistent one — rather than
  // OFFER_HAS_NO_CUSTOMER, which fires only when no customerId is supplied
  // at all. Either way, the core invariant holds: never attached, never an Order.)
  await assert.rejects(
    () => acceptOffer({ offerId: offer._id, merchantId: merchant._id, customerId: customer._id }),
    (err: unknown) => err instanceof OfferAcceptanceError && err.reason === 'CUSTOMER_MISMATCH',
  );
  assert.strictEqual(await Order.countDocuments({ offerId: offer._id }), 0);
  const stored = await Offer.findById(offer._id);
  assert.strictEqual(stored?.customerId, undefined);
});

// --- 7/8. Persisted snapshot used, live Product changes have no effect -----

test('7. the created Order uses the persisted Offer snapshot, not any live Product data', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const productId = new Types.ObjectId();
  const offer = await createOffer(merchant._id, {
    customerId: customer._id,
    lineItems: [{ productId, name: 'Frozen Name', quantity: 3, unitPrice: 111111, unitCost: 22222 }],
    originalAmount: 333333,
    finalAmount: 333333,
  });

  const result = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });

  assert.strictEqual(result.order.lineItems.length, 1);
  assert.strictEqual(result.order.lineItems[0].name, 'Frozen Name');
  assert.strictEqual(result.order.lineItems[0].quantity, 3);
  assert.strictEqual(result.order.lineItems[0].unitPrice, 111111);
  assert.strictEqual(result.order.lineItems[0].unitCost, 22222);
  assert.strictEqual(result.order.amount, 333333);
});

// --- 9. Duplicate acceptance cannot create a second Order --------------------

test('9. accepting the same Offer twice returns the existing Order, does not create a second one', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: customer._id });

  const first = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });
  const second = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });

  assert.strictEqual(first.alreadyAccepted, false);
  assert.strictEqual(second.alreadyAccepted, true);
  assert.strictEqual(second.order._id.toString(), first.order._id.toString());
  assert.strictEqual(await Order.countDocuments({ offerId: offer._id }), 1);
});

// --- 10. Concurrent acceptance cannot create duplicate Orders ---------------

test('10. concurrent acceptance of the same Offer creates exactly one Order', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: customer._id });

  const attempts = await Promise.allSettled([
    acceptOffer({ offerId: offer._id, merchantId: merchant._id }),
    acceptOffer({ offerId: offer._id, merchantId: merchant._id }),
    acceptOffer({ offerId: offer._id, merchantId: merchant._id }),
  ]);

  const orders = await Order.find({ offerId: offer._id });
  assert.strictEqual(orders.length, 1, 'exactly one Order must exist after concurrent acceptance');

  for (const attempt of attempts) {
    if (attempt.status === 'fulfilled') {
      assert.strictEqual(attempt.value.order._id.toString(), orders[0]._id.toString());
    } else {
      // Any rejection must be our own typed error, never a raw Mongo duplicate-key error.
      assert.ok(attempt.reason instanceof OfferAcceptanceError, 'a rejected attempt must be an OfferAcceptanceError, not a raw driver error');
    }
  }
});

// --- 11. Existing Order state semantics remain intact ------------------------

test('11. the created Order composes correctly with the existing confirmOrderPaid state machine', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: customer._id });

  const { order } = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });
  assert.strictEqual(order.orderStatus, 'CREATED');
  assert.strictEqual(order.paymentStatus, 'PENDING');

  // Give it a razorpay.orderId the way a future Step 3 would, then confirm it
  // through the UNCHANGED, existing order.service.ts state machine.
  const razorpayOrderId = `order_TEST_${order._id.toString()}`;
  order.razorpay = { orderId: razorpayOrderId };
  await order.save();

  const { confirmOrderPaid } = await import('./order.service.js');
  const { order: confirmed, alreadyConfirmed } = await confirmOrderPaid({ razorpayOrderId });

  assert.strictEqual(alreadyConfirmed, false);
  assert.strictEqual(confirmed.orderStatus, 'CONFIRMED');
  assert.strictEqual(confirmed.paymentStatus, 'CAPTURED');
});

// --- 12. Integer monetary values remain intact -------------------------------

test('12. all monetary values on the created Order are integer minor units', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, {
    customerId: customer._id,
    lineItems: [{ productId: new Types.ObjectId(), name: 'X', quantity: 2, unitPrice: 333333, unitCost: 111111 }],
    finalAmount: 666666,
  });

  const { order } = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });

  assert.ok(Number.isInteger(order.amount));
  for (const li of order.lineItems) {
    assert.ok(Number.isInteger(li.unitPrice));
    assert.ok(Number.isInteger(li.unitCost));
  }
});

// --- No mutation --------------------------------------------------------------

test('acceptOffer does not mutate its params object', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: customer._id });
  const params = { offerId: offer._id, merchantId: merchant._id, customerId: customer._id };
  const snapshot = JSON.parse(JSON.stringify(params));

  await acceptOffer(params);

  assert.deepStrictEqual(JSON.parse(JSON.stringify(params)), snapshot);
});

// --- Merchant Console "Live Activity" wiring (docs/decision-contract.md §26) --

test('a fresh acceptance records OFFER_ACCEPTED and ORDER_CREATED AuditEvents for the merchant', async () => {
  const { AuditEvent } = await import('../models/audit-event.model.js');
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: customer._id });

  const { order } = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });

  const events = await AuditEvent.find({ merchantId: merchant._id }).sort({ createdAt: 1 });
  assert.deepStrictEqual(events.map((e) => e.eventType), ['OFFER_ACCEPTED', 'ORDER_CREATED']);
  assert.strictEqual(events[1].orderId?.toString(), order._id.toString());
  assert.ok(events.every((e) => e.offerId?.toString() === offer._id.toString()));
});

test('an idempotent replay of an already-accepted Offer does not record a second pair of AuditEvents', async () => {
  const { AuditEvent } = await import('../models/audit-event.model.js');
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const offer = await createOffer(merchant._id, { customerId: customer._id });

  await acceptOffer({ offerId: offer._id, merchantId: merchant._id });
  const second = await acceptOffer({ offerId: offer._id, merchantId: merchant._id });

  assert.strictEqual(second.alreadyAccepted, true);
  const events = await AuditEvent.find({ merchantId: merchant._id });
  assert.strictEqual(events.length, 2, 'only the first, genuinely-new acceptance should have recorded events');
});
