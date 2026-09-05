import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type {
  issueAuthorization as IssueAuthorizationFn,
  verifyAuthorizationForOrder as VerifyAuthorizationForOrderFn,
  assertAuthorizationSatisfiesOrder as AssertAuthorizationSatisfiesOrderFn,
  AGENT_ID as AgentIdConst,
} from './payment-authorization.service';
import type { PaymentAuthorizationError as PaymentAuthorizationErrorClass } from './payment-authorization.errors';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Offer as OfferModel } from '../models/offer.model';
import type { Order as OrderModel } from '../models/order.model';
import type { PaymentAuthorization as PaymentAuthorizationModel } from '../models/payment-authorization.model';
import type { signAuthorization as SignAuthorizationFn } from './payment-authorization-signing.service';

let issueAuthorization: typeof IssueAuthorizationFn;
let verifyAuthorizationForOrder: typeof VerifyAuthorizationForOrderFn;
let assertAuthorizationSatisfiesOrder: typeof AssertAuthorizationSatisfiesOrderFn;
let AGENT_ID: typeof AgentIdConst;
let PaymentAuthorizationError: typeof PaymentAuthorizationErrorClass;
let Merchant: typeof MerchantModel;
let Customer: typeof CustomerModel;
let Offer: typeof OfferModel;
let Order: typeof OrderModel;
let PaymentAuthorization: typeof PaymentAuthorizationModel;
let signAuthorization: typeof SignAuthorizationFn;

const SECRET = 'test_agent_authorization_secret_for_service_tests';

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('payment-authorization-service');

  ({ issueAuthorization, verifyAuthorizationForOrder, assertAuthorizationSatisfiesOrder, AGENT_ID } = await import(
    './payment-authorization.service.js'
  ));
  ({ PaymentAuthorizationError } = await import('./payment-authorization.errors.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ Customer } = await import('../models/customer.model.js'));
  ({ Offer } = await import('../models/offer.model.js'));
  ({ Order } = await import('../models/order.model.js'));
  ({ PaymentAuthorization } = await import('../models/payment-authorization.model.js'));
  ({ signAuthorization } = await import('./payment-authorization-signing.service.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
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

async function createCustomer(merchantId: Types.ObjectId, customerRef?: string) {
  return Customer.create({ merchantId, customerRef: customerRef ?? `cust-${new Types.ObjectId().toString()}` });
}

async function createOfferAndOrder(
  merchantId: Types.ObjectId,
  customerId: Types.ObjectId,
  amount = 100000,
) {
  const offer = await Offer.create({
    merchantId,
    customerId,
    policyId: new Types.ObjectId(),
    strategy: 'DIRECT',
    lineItems: [{ productId: new Types.ObjectId(), name: 'Widget', quantity: 1, unitPrice: amount, unitCost: 50000 }],
    originalAmount: amount,
    discountAmount: 0,
    finalAmount: amount,
    expectedMarginAmount: amount - 50000,
    expectedMarginPercent: 50,
    explanation: 'Direct sale',
    status: 'ACCEPTED',
  });
  const order = await Order.create({
    merchantId,
    customerId,
    offerId: offer._id,
    lineItems: offer.lineItems,
    amount,
    currency: 'INR',
    orderStatus: 'CREATED',
  });
  return { offer, order };
}

// --- issueAuthorization -------------------------------------------------------

test('issueAuthorization creates an ACTIVE authorization with a valid signature under AGENT_ID', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);

  const authorization = await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });

  assert.strictEqual(authorization.status, 'ACTIVE');
  assert.strictEqual(authorization.agentId, AGENT_ID);
  assert.strictEqual(authorization.customerRef, customer.customerRef);
  assert.ok(authorization.authorizationId.length > 0);
  assert.ok(authorization.signature.length > 0);

  const stored = await PaymentAuthorization.findById(authorization._id);
  assert.strictEqual(stored?.authorizationId, authorization.authorizationId);
});

test('issueAuthorization defaults allowedMerchantIds to every active Merchant when omitted', async () => {
  const merchant = await createMerchant();
  const otherMerchant = await createMerchant();
  const inactiveMerchant = await Merchant.create({
    merchantCode: `merchant-${new Types.ObjectId().toString()}`,
    name: 'Inactive Merchant',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: false,
  });
  const customer = await createCustomer(merchant._id);

  const authorization = await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });

  // Asserted as a subset, not an exact set: this file shares one DB across
  // tests with no per-test cleanup, so an earlier test's own active Merchant
  // may legitimately still be present.
  const allowedIds = authorization.allowedMerchantIds.map((id) => id.toString());
  assert.ok(allowedIds.includes(merchant._id.toString()));
  assert.ok(allowedIds.includes(otherMerchant._id.toString()));
  assert.ok(!allowedIds.includes(inactiveMerchant._id.toString()));
});

// --- verifyAuthorizationForOrder: end-to-end lookup ---------------------------

test('verifyAuthorizationForOrder succeeds for a valid authorization matching the Order', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  const { order } = await createOfferAndOrder(merchant._id, customer._id, 100000);

  const authorization = await verifyAuthorizationForOrder({ merchantId: merchant._id, order, secret: SECRET });
  assert.strictEqual(authorization.customerRef, customer.customerRef);
});

test('verifyAuthorizationForOrder succeeds even when the Order used a DIFFERENT merchant-scoped Customer document for the SAME customerRef', async () => {
  const merchantA = await createMerchant();
  const merchantB = await createMerchant();
  const sharedRef = `cust-shared-${new Types.ObjectId().toString()}`;
  await createCustomer(merchantA._id, sharedRef); // same shopper's OTHER merchant-scoped Customer doc
  const customerAtB = await createCustomer(merchantB._id, sharedRef);

  await issueAuthorization({
    merchantId: merchantA._id,
    customerRef: sharedRef,
    allowedMerchantIds: [merchantA._id, merchantB._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });

  // The Order was negotiated with Merchant B, so it uses customerAtB — a
  // DIFFERENT Customer._id than the one implicitly tied to the authorization
  // at issuance. This is exactly the cross-merchant scenario customerRef
  // binding exists to support.
  const { order } = await createOfferAndOrder(merchantB._id, customerAtB._id, 100000);

  const authorization = await verifyAuthorizationForOrder({ merchantId: merchantB._id, order, secret: SECRET });
  assert.strictEqual(authorization.customerRef, sharedRef);
});

test('verifyAuthorizationForOrder throws AUTHORIZATION_NOT_FOUND when no authorization exists for the customer', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const { order } = await createOfferAndOrder(merchant._id, customer._id, 100000);

  await assert.rejects(
    () => verifyAuthorizationForOrder({ merchantId: merchant._id, order, secret: SECRET }),
    (err: unknown) => {
      assert.ok(err instanceof PaymentAuthorizationError);
      assert.strictEqual(err.reason, 'AUTHORIZATION_NOT_FOUND');
      assert.strictEqual(err.statusCode, 404);
      return true;
    },
  );
});

// --- assertAuthorizationSatisfiesOrder: deterministic gate, one branch each --

async function makeAuthorization(
  merchantId: Types.ObjectId,
  customerRef: string,
  overrides: Record<string, unknown> = {},
) {
  const base = await issueAuthorization({
    merchantId,
    customerRef,
    allowedMerchantIds: [merchantId],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  if (Object.keys(overrides).length === 0) {
    return base;
  }
  // Apply overrides directly (in memory, unsaved) WITHOUT re-signing — this is
  // exactly how a genuinely tampered/expired/revoked authorization looks to a
  // verifier: fields diverge from what the stored signature attests to.
  Object.assign(base, overrides);
  return base;
}

test('assertAuthorizationSatisfiesOrder: valid authorization passes for a matching Order', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const authorization = await makeAuthorization(merchant._id, customer.customerRef);
  const { order } = await createOfferAndOrder(merchant._id, customer._id, 100000);

  assert.doesNotThrow(() =>
    assertAuthorizationSatisfiesOrder({
      authorization,
      order,
      orderCustomerRef: customer.customerRef,
      offerFinalAmount: order.amount,
      secret: SECRET,
    }),
  );
});

test('assertAuthorizationSatisfiesOrder: AUTHORIZATION_TAMPERED when a field is changed without re-signing', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const authorization = await makeAuthorization(merchant._id, customer.customerRef, { maxAmount: 999999999 });
  const { order } = await createOfferAndOrder(merchant._id, customer._id, 100000);

  assert.throws(
    () =>
      assertAuthorizationSatisfiesOrder({
        authorization,
        order,
        orderCustomerRef: customer.customerRef,
        offerFinalAmount: order.amount,
        secret: SECRET,
      }),
    (err: unknown) => err instanceof PaymentAuthorizationError && err.reason === 'AUTHORIZATION_TAMPERED' && err.statusCode === 409,
  );
});

test('assertAuthorizationSatisfiesOrder: AUTHORIZATION_REVOKED when status is REVOKED', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const authorization = await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  authorization.status = 'REVOKED';
  await authorization.save();
  const { order } = await createOfferAndOrder(merchant._id, customer._id, 100000);

  assert.throws(
    () =>
      assertAuthorizationSatisfiesOrder({
        authorization,
        order,
        orderCustomerRef: customer.customerRef,
        offerFinalAmount: order.amount,
        secret: SECRET,
      }),
    (err: unknown) => err instanceof PaymentAuthorizationError && err.reason === 'AUTHORIZATION_REVOKED' && err.statusCode === 409,
  );
});

test('assertAuthorizationSatisfiesOrder: AUTHORIZATION_EXPIRED when expiresAt is in the past', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const authorization = await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() - 60 * 1000),
    secret: SECRET,
  });
  const { order } = await createOfferAndOrder(merchant._id, customer._id, 100000);

  assert.throws(
    () =>
      assertAuthorizationSatisfiesOrder({
        authorization,
        order,
        orderCustomerRef: customer.customerRef,
        offerFinalAmount: order.amount,
        secret: SECRET,
      }),
    (err: unknown) => err instanceof PaymentAuthorizationError && err.reason === 'AUTHORIZATION_EXPIRED' && err.statusCode === 409,
  );
});

test('assertAuthorizationSatisfiesOrder: MERCHANT_NOT_ALLOWED when the Order merchant is not in allowedMerchantIds', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const authorization = await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [new Types.ObjectId()], // deliberately excludes the real merchant
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  const { order } = await createOfferAndOrder(merchant._id, customer._id, 100000);

  assert.throws(
    () =>
      assertAuthorizationSatisfiesOrder({
        authorization,
        order,
        orderCustomerRef: customer.customerRef,
        offerFinalAmount: order.amount,
        secret: SECRET,
      }),
    (err: unknown) => err instanceof PaymentAuthorizationError && err.reason === 'MERCHANT_NOT_ALLOWED' && err.statusCode === 403,
  );
});

test('assertAuthorizationSatisfiesOrder: CUSTOMER_MISMATCH when the Order belongs to a different customerRef', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const otherCustomer = await createCustomer(merchant._id);
  const authorization = await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  const { order } = await createOfferAndOrder(merchant._id, otherCustomer._id, 100000);

  assert.throws(
    () =>
      assertAuthorizationSatisfiesOrder({
        authorization,
        order,
        orderCustomerRef: otherCustomer.customerRef,
        offerFinalAmount: order.amount,
        secret: SECRET,
      }),
    (err: unknown) => err instanceof PaymentAuthorizationError && err.reason === 'CUSTOMER_MISMATCH' && err.statusCode === 403,
  );
});

test('assertAuthorizationSatisfiesOrder: AGENT_NOT_AUTHORIZED when a genuinely-signed authorization names a different agent', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  // agentId is part of the signed content, so a "wrong agent" authorization
  // must be signed AS that agent — not produced by mutating a real
  // AGENT_ID-signed authorization post-hoc (that would be tampering, covered
  // by its own test above). This models an authorization that is completely
  // authentic, just never valid for the current server agent identity.
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
  const otherAgentId = 'some-other-agent';
  const signature = signAuthorization(
    {
      authorizationId: 'auth_other_agent',
      customerRef: customer.customerRef,
      agentId: otherAgentId,
      allowedMerchantIds: [merchant._id.toString()],
      maxAmount: 500000,
      currency: 'INR',
      expiresAt: expiresAt.toISOString(),
    },
    SECRET,
  );
  const authorization = await PaymentAuthorization.create({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    authorizationId: 'auth_other_agent',
    agentId: otherAgentId,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt,
    status: 'ACTIVE',
    signature,
  });
  const { order } = await createOfferAndOrder(merchant._id, customer._id, 100000);

  assert.throws(
    () =>
      assertAuthorizationSatisfiesOrder({
        authorization,
        order,
        orderCustomerRef: customer.customerRef,
        offerFinalAmount: order.amount,
        secret: SECRET,
      }),
    (err: unknown) => err instanceof PaymentAuthorizationError && err.reason === 'AGENT_NOT_AUTHORIZED' && err.statusCode === 403,
  );
});

test('assertAuthorizationSatisfiesOrder: AMOUNT_EXCEEDS_BUDGET when Order.amount exceeds maxAmount', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const authorization = await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 50000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  const { order } = await createOfferAndOrder(merchant._id, customer._id, 100000); // exceeds maxAmount

  assert.throws(
    () =>
      assertAuthorizationSatisfiesOrder({
        authorization,
        order,
        orderCustomerRef: customer.customerRef,
        offerFinalAmount: order.amount,
        secret: SECRET,
      }),
    (err: unknown) => err instanceof PaymentAuthorizationError && err.reason === 'AMOUNT_EXCEEDS_BUDGET' && err.statusCode === 409,
  );
});

test('assertAuthorizationSatisfiesOrder: throws a plain (non-PaymentAuthorizationError) Error when Order.amount does not match the Offer finalAmount snapshot', async () => {
  const merchant = await createMerchant();
  const customer = await createCustomer(merchant._id);
  const authorization = await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });
  const { order } = await createOfferAndOrder(merchant._id, customer._id, 100000);

  assert.throws(
    () =>
      assertAuthorizationSatisfiesOrder({
        authorization,
        order,
        orderCustomerRef: customer.customerRef,
        offerFinalAmount: 1,
        secret: SECRET,
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(!(err instanceof PaymentAuthorizationError), 'must not be a client-facing PaymentAuthorizationError');
      return true;
    },
  );
});
