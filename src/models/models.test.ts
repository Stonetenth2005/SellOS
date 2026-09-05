import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { Merchant, Product, Customer, MerchantPolicy, Offer, Order, Payment, AuditEvent, PaymentAuthorization } from './index';

const oid = () => new Types.ObjectId();

test('Merchant: rejects missing required fields and bad enum', () => {
  const doc = new Merchant({});
  const err = doc.validateSync();
  assert.ok(err);
  assert.ok(err?.errors.merchantCode);
  assert.ok(err?.errors.name);
  assert.ok(err?.errors.currency);
  assert.ok(err?.errors.businessObjective);
  assert.ok(err?.errors.isActive);

  const badEnum = new Merchant({
    merchantCode: 'acme',
    name: 'Acme',
    currency: 'INR',
    businessObjective: 'NOT_A_VALUE',
    isActive: true,
  });
  assert.ok(badEnum.validateSync()?.errors.businessObjective);
});

test('Merchant: accepts a valid document', () => {
  const doc = new Merchant({
    merchantCode: 'acme',
    name: 'Acme',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: true,
  });
  assert.strictEqual(doc.validateSync(), undefined);
});

test('Product: rejects negative price/cost/inventory', () => {
  const doc = new Product({
    merchantId: oid(),
    name: 'Widget',
    description: 'A widget',
    category: 'general',
    price: -1,
    cost: -1,
    inventory: { quantity: -5, trackInventory: true },
    isActive: true,
  });
  const err = doc.validateSync();
  assert.ok(err?.errors.price);
  assert.ok(err?.errors.cost);
  assert.ok(err?.errors['inventory.quantity']);
});

test('Product: accepts a valid document', () => {
  const doc = new Product({
    merchantId: oid(),
    name: 'Widget',
    description: 'A widget',
    category: 'general',
    price: 100,
    cost: 40,
    inventory: { quantity: 10, trackInventory: true },
    isActive: true,
  });
  assert.strictEqual(doc.validateSync(), undefined);
});

test('Product: price/cost are integer minor currency units — accepts integers, rejects fractions', () => {
  const fractional = new Product({
    merchantId: oid(),
    name: 'Widget',
    description: 'A widget',
    category: 'general',
    price: 499900.5,
    cost: 199900.25,
    inventory: { quantity: 10, trackInventory: true },
    isActive: true,
  });
  const err = fractional.validateSync();
  assert.ok(err?.errors.price);
  assert.ok(err?.errors.cost);

  const wholeMinorUnits = new Product({
    merchantId: oid(),
    name: 'Widget',
    description: 'A widget',
    category: 'general',
    price: 499900,
    cost: 199900,
    inventory: { quantity: 10, trackInventory: true },
    isActive: true,
  });
  assert.strictEqual(wholeMinorUnits.validateSync(), undefined);
});

test('Customer: rejects missing required fields; stats block is optional', () => {
  const missing = new Customer({});
  const err = missing.validateSync();
  assert.ok(err?.errors.merchantId);
  assert.ok(err?.errors.customerRef);

  const withoutStats = new Customer({ merchantId: oid(), customerRef: 'ext-123' });
  assert.strictEqual(withoutStats.validateSync(), undefined);
  assert.strictEqual(withoutStats.stats, undefined);
});

test('Customer: rejects negative stats values when stats are provided', () => {
  const doc = new Customer({
    merchantId: oid(),
    customerRef: 'ext-123',
    stats: { totalOrders: -1, totalSpend: -1 },
  });
  const err = doc.validateSync();
  assert.ok(err?.errors['stats.totalOrders']);
  assert.ok(err?.errors['stats.totalSpend']);
});

test('MerchantPolicy: rejects out-of-range percentages, non-integer bundle size, bad strategy enum', () => {
  const doc = new MerchantPolicy({
    merchantId: oid(),
    maxDiscountPercentage: 150,
    minMarginPercentage: -5,
    maxBundleSize: 2.5,
    maxOfferAmount: 1000,
    maxTransactionValue: 1000,
    allowedStrategies: ['NOT_A_STRATEGY'],
    requiresCustomerApproval: true,
    isActive: true,
  });
  const err = doc.validateSync();
  assert.ok(err?.errors.maxDiscountPercentage);
  assert.ok(err?.errors.minMarginPercentage);
  assert.ok(err?.errors.maxBundleSize);
  assert.ok(err?.errors['allowedStrategies.0']);
});

test('MerchantPolicy: accepts a valid document', () => {
  const doc = new MerchantPolicy({
    merchantId: oid(),
    maxDiscountPercentage: 20,
    minMarginPercentage: 15,
    maxBundleSize: 5,
    maxOfferAmount: 5000,
    maxTransactionValue: 5000,
    allowedStrategies: ['DISCOUNT', 'BUNDLE'],
    requiresCustomerApproval: true,
    isActive: true,
  });
  assert.strictEqual(doc.validateSync(), undefined);
});

test('MerchantPolicy: maxOfferAmount/maxTransactionValue are integer minor currency units; percentages stay fractional', () => {
  const doc = new MerchantPolicy({
    merchantId: oid(),
    maxDiscountPercentage: 23.5,
    minMarginPercentage: 15,
    maxBundleSize: 5,
    maxOfferAmount: 500000.5,
    maxTransactionValue: 500000.75,
    allowedStrategies: ['DISCOUNT'],
    requiresCustomerApproval: true,
    isActive: true,
  });
  const err = doc.validateSync();
  assert.ok(err?.errors.maxOfferAmount);
  assert.ok(err?.errors.maxTransactionValue);
  assert.strictEqual(err?.errors.maxDiscountPercentage, undefined);

  const wholeMinorUnits = new MerchantPolicy({
    merchantId: oid(),
    maxDiscountPercentage: 23.5,
    minMarginPercentage: 15,
    maxBundleSize: 5,
    maxOfferAmount: 500000,
    maxTransactionValue: 500000,
    allowedStrategies: ['DISCOUNT'],
    requiresCustomerApproval: true,
    isActive: true,
  });
  assert.strictEqual(wholeMinorUnits.validateSync(), undefined);
});

test('Offer: DRAFT offer without policyValidation is valid; bad status enum is rejected', () => {
  const valid = new Offer({
    merchantId: oid(),
    policyId: oid(),
    strategy: 'DISCOUNT',
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    originalAmount: 100,
    discountAmount: 10,
    finalAmount: 90,
    expectedMarginAmount: 50,
    expectedMarginPercent: 55.5,
    explanation: 'Discount applied',
  });
  assert.strictEqual(valid.validateSync(), undefined);
  assert.strictEqual(valid.status, 'DRAFT');

  const invalid = new Offer({ ...valid.toObject(), status: 'NOT_A_STATUS' });
  assert.ok(invalid.validateSync()?.errors.status);
});

test('Offer: allows negative expected margin (loss-making offer)', () => {
  const doc = new Offer({
    merchantId: oid(),
    policyId: oid(),
    strategy: 'DISCOUNT',
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    originalAmount: 100,
    discountAmount: 90,
    finalAmount: 10,
    expectedMarginAmount: -30,
    expectedMarginPercent: -300,
    explanation: 'Loss-leading offer',
  });
  assert.strictEqual(doc.validateSync(), undefined);
});

test('Offer: amount fields are integer minor currency units — rejects fractions, accepts integers', () => {
  const fractional = new Offer({
    merchantId: oid(),
    policyId: oid(),
    strategy: 'DISCOUNT',
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    originalAmount: 499900.5,
    discountAmount: 5000.25,
    finalAmount: 494900.25,
    expectedMarginAmount: 100000.5,
    expectedMarginPercent: 20.5,
    explanation: 'Discount applied',
  });
  const err = fractional.validateSync();
  assert.ok(err?.errors.originalAmount);
  assert.ok(err?.errors.discountAmount);
  assert.ok(err?.errors.finalAmount);
  assert.ok(err?.errors.expectedMarginAmount);
  assert.strictEqual(err?.errors.expectedMarginPercent, undefined);

  const wholeMinorUnits = new Offer({
    merchantId: oid(),
    policyId: oid(),
    strategy: 'DISCOUNT',
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    originalAmount: 499900,
    discountAmount: 5000,
    finalAmount: 494900,
    expectedMarginAmount: 100000,
    expectedMarginPercent: 20.5,
    explanation: 'Discount applied',
  });
  assert.strictEqual(wholeMinorUnits.validateSync(), undefined);
});

test('Offer: negative integer expectedMarginAmount remains valid (loss-making offer)', () => {
  const doc = new Offer({
    merchantId: oid(),
    policyId: oid(),
    strategy: 'DISCOUNT',
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    originalAmount: 100000,
    discountAmount: 150000,
    finalAmount: 0,
    expectedMarginAmount: -50000,
    expectedMarginPercent: -50,
    explanation: 'Loss-leading offer',
  });
  assert.strictEqual(doc.validateSync(), undefined);
});

test('Offer: fractional negative expectedMarginAmount is rejected (still must be an integer)', () => {
  const doc = new Offer({
    merchantId: oid(),
    policyId: oid(),
    strategy: 'DISCOUNT',
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    originalAmount: 100000,
    discountAmount: 150000,
    finalAmount: 0,
    expectedMarginAmount: -50000.5,
    expectedMarginPercent: -50.5,
    explanation: 'Loss-leading offer',
  });
  const err = doc.validateSync();
  assert.ok(err?.errors.expectedMarginAmount);
  assert.strictEqual(err?.errors.expectedMarginPercent, undefined);
});

test('Offer: policyValidation subdocument requires passed/checkedAt when present', () => {
  const doc = new Offer({
    merchantId: oid(),
    policyId: oid(),
    strategy: 'DISCOUNT',
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    originalAmount: 100,
    discountAmount: 10,
    finalAmount: 90,
    expectedMarginAmount: 50,
    expectedMarginPercent: 55.5,
    explanation: 'Discount applied',
    policyValidation: {},
  });
  const err = doc.validateSync();
  assert.ok(err?.errors['policyValidation.passed']);
  assert.ok(err?.errors['policyValidation.checkedAt']);
});

test('Order: defaults orderStatus/paymentStatus, rejects negative amount', () => {
  const doc = new Order({
    merchantId: oid(),
    customerId: oid(),
    offerId: oid(),
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    amount: -5,
    currency: 'INR',
  });
  assert.strictEqual(doc.orderStatus, 'CREATED');
  assert.strictEqual(doc.paymentStatus, 'PENDING');
  assert.ok(doc.validateSync()?.errors.amount);
});

test('Order: accepts a valid document', () => {
  const doc = new Order({
    merchantId: oid(),
    customerId: oid(),
    offerId: oid(),
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    amount: 90,
    currency: 'INR',
  });
  assert.strictEqual(doc.validateSync(), undefined);
});

test('Order: amount is an integer minor currency unit — rejects fractions, accepts integers', () => {
  const fractional = new Order({
    merchantId: oid(),
    customerId: oid(),
    offerId: oid(),
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    amount: 494900.99,
    currency: 'INR',
  });
  assert.ok(fractional.validateSync()?.errors.amount);

  const wholeMinorUnits = new Order({
    merchantId: oid(),
    customerId: oid(),
    offerId: oid(),
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 100, unitCost: 40 }],
    amount: 494900,
    currency: 'INR',
  });
  assert.strictEqual(wholeMinorUnits.validateSync(), undefined);
});

test('Line-item snapshot: unitPrice/unitCost are integer minor currency units — rejects fractions, accepts integers', () => {
  const fractional = new Offer({
    merchantId: oid(),
    policyId: oid(),
    strategy: 'DISCOUNT',
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 499900.5, unitCost: 199900.25 }],
    originalAmount: 499900,
    discountAmount: 0,
    finalAmount: 499900,
    expectedMarginAmount: 300000,
    expectedMarginPercent: 60,
    explanation: 'Direct sale',
  });
  const err = fractional.validateSync();
  assert.ok(err?.errors['lineItems.0.unitPrice']);
  assert.ok(err?.errors['lineItems.0.unitCost']);

  const wholeMinorUnits = new Order({
    merchantId: oid(),
    customerId: oid(),
    offerId: oid(),
    lineItems: [{ productId: oid(), name: 'Widget', quantity: 1, unitPrice: 499900, unitCost: 199900 }],
    amount: 499900,
    currency: 'INR',
  });
  assert.strictEqual(wholeMinorUnits.validateSync(), undefined);
});

test('Payment: accepts a valid CAPTURED payment attempt', () => {
  const doc = new Payment({
    merchantId: oid(),
    orderId: oid(),
    razorpayOrderId: 'order_ABC123',
    razorpayPaymentId: 'pay_ABC123',
    amount: 499900,
    currency: 'INR',
    status: 'CAPTURED',
    method: 'CARD',
    capturedAt: new Date(),
  });
  assert.strictEqual(doc.validateSync(), undefined);
});

test('Payment: accepts a valid FAILED payment attempt (no capturedAt)', () => {
  const doc = new Payment({
    merchantId: oid(),
    orderId: oid(),
    razorpayOrderId: 'order_ABC123',
    razorpayPaymentId: 'pay_XYZ789',
    amount: 499900,
    currency: 'INR',
    status: 'FAILED',
    method: 'UPI',
  });
  assert.strictEqual(doc.validateSync(), undefined);
  assert.strictEqual(doc.capturedAt, undefined);
});

test('Payment: rejects missing required fields and bad status/method enums', () => {
  const doc = new Payment({});
  const err = doc.validateSync();
  assert.ok(err?.errors.merchantId);
  assert.ok(err?.errors.orderId);
  assert.ok(err?.errors.razorpayOrderId);
  assert.ok(err?.errors.razorpayPaymentId);
  assert.ok(err?.errors.amount);
  assert.ok(err?.errors.currency);
  assert.ok(err?.errors.status);
  assert.ok(err?.errors.method);

  const badEnums = new Payment({
    merchantId: oid(),
    orderId: oid(),
    razorpayOrderId: 'order_ABC123',
    razorpayPaymentId: 'pay_ABC123',
    amount: 499900,
    currency: 'INR',
    status: 'NOT_A_STATUS',
    method: 'NOT_A_METHOD',
  });
  const badErr = badEnums.validateSync();
  assert.ok(badErr?.errors.status);
  assert.ok(badErr?.errors.method);
});

test('Payment: amount is an integer minor currency unit — rejects fractions, accepts integers', () => {
  const fractional = new Payment({
    merchantId: oid(),
    orderId: oid(),
    razorpayOrderId: 'order_ABC123',
    razorpayPaymentId: 'pay_ABC123',
    amount: 499900.5,
    currency: 'INR',
    status: 'CAPTURED',
    method: 'CARD',
  });
  assert.ok(fractional.validateSync()?.errors.amount);

  const wholeMinorUnits = new Payment({
    merchantId: oid(),
    orderId: oid(),
    razorpayOrderId: 'order_ABC123',
    razorpayPaymentId: 'pay_ABC123',
    amount: 499900,
    currency: 'INR',
    status: 'CAPTURED',
    method: 'CARD',
  });
  assert.strictEqual(wholeMinorUnits.validateSync(), undefined);
});

test('Payment: razorpayPaymentId has a unique index; razorpayOrderId does not', () => {
  const indexes = Payment.schema.indexes();
  const paymentIdIndex = indexes.find(([keys]) => Object.keys(keys).join(',') === 'razorpayPaymentId');
  assert.ok(paymentIdIndex, 'expected an index on razorpayPaymentId');
  assert.strictEqual(paymentIdIndex?.[1].unique, true);

  const orderIdIndex = indexes.find(([keys]) => Object.keys(keys).join(',') === 'razorpayOrderId');
  assert.ok(orderIdIndex, 'expected an index on razorpayOrderId');
  assert.notStrictEqual(orderIdIndex?.[1].unique, true);
});

test('Payment: multiple documents may reference the same razorpayOrderId', () => {
  const sharedRazorpayOrderId = 'order_SHARED';
  const attempt1 = new Payment({
    merchantId: oid(),
    orderId: oid(),
    razorpayOrderId: sharedRazorpayOrderId,
    razorpayPaymentId: 'pay_ATTEMPT1',
    amount: 499900,
    currency: 'INR',
    status: 'FAILED',
    method: 'CARD',
  });
  const attempt2 = new Payment({
    merchantId: oid(),
    orderId: oid(),
    razorpayOrderId: sharedRazorpayOrderId,
    razorpayPaymentId: 'pay_ATTEMPT2',
    amount: 499900,
    currency: 'INR',
    status: 'CAPTURED',
    method: 'CARD',
    capturedAt: new Date(),
  });
  assert.strictEqual(attempt1.validateSync(), undefined);
  assert.strictEqual(attempt2.validateSync(), undefined);
  assert.strictEqual(attempt1.razorpayOrderId, attempt2.razorpayOrderId);
});

test('Payment: accepts a valid CAPTURED payment without a failure subdocument', () => {
  const doc = new Payment({
    merchantId: oid(),
    orderId: oid(),
    razorpayOrderId: 'order_ABC123',
    razorpayPaymentId: 'pay_ABC123',
    amount: 499900,
    currency: 'INR',
    status: 'CAPTURED',
    method: 'CARD',
    capturedAt: new Date(),
  });
  assert.strictEqual(doc.validateSync(), undefined);
  assert.strictEqual(doc.failure, undefined);
});

test('Payment: accepts a FAILED payment with all five failure diagnostic fields', () => {
  const doc = new Payment({
    merchantId: oid(),
    orderId: oid(),
    razorpayOrderId: 'order_ABC123',
    razorpayPaymentId: 'pay_FAILALL',
    amount: 499900,
    currency: 'INR',
    status: 'FAILED',
    method: 'CARD',
    failure: {
      code: 'BAD_REQUEST_ERROR',
      description: 'The card has expired',
      source: 'customer',
      step: 'payment_authorization',
      reason: 'card_expired',
    },
  });
  assert.strictEqual(doc.validateSync(), undefined);
  assert.strictEqual(doc.failure?.code, 'BAD_REQUEST_ERROR');
  assert.strictEqual(doc.failure?.description, 'The card has expired');
  assert.strictEqual(doc.failure?.source, 'customer');
  assert.strictEqual(doc.failure?.step, 'payment_authorization');
  assert.strictEqual(doc.failure?.reason, 'card_expired');
});

test('Payment: accepts a FAILED payment with only some failure diagnostic fields present', () => {
  const doc = new Payment({
    merchantId: oid(),
    orderId: oid(),
    razorpayOrderId: 'order_ABC123',
    razorpayPaymentId: 'pay_FAILPARTIAL',
    amount: 499900,
    currency: 'INR',
    status: 'FAILED',
    method: 'UPI',
    failure: {
      code: 'GATEWAY_ERROR',
      reason: 'payment_failed',
    },
  });
  assert.strictEqual(doc.validateSync(), undefined);
  assert.strictEqual(doc.failure?.code, 'GATEWAY_ERROR');
  assert.strictEqual(doc.failure?.reason, 'payment_failed');
  assert.strictEqual(doc.failure?.description, undefined);
  assert.strictEqual(doc.failure?.source, undefined);
  assert.strictEqual(doc.failure?.step, undefined);
});

test('Payment: failure subdocument is embedded and does not require its own _id', () => {
  const doc = new Payment({
    merchantId: oid(),
    orderId: oid(),
    razorpayOrderId: 'order_ABC123',
    razorpayPaymentId: 'pay_NOID',
    amount: 499900,
    currency: 'INR',
    status: 'FAILED',
    method: 'CARD',
    failure: {
      code: 'BAD_REQUEST_ERROR',
    },
  });
  assert.strictEqual(doc.validateSync(), undefined);
  assert.strictEqual((doc.failure as unknown as { _id?: unknown })._id, undefined);
});

test('Payment: references Merchant and Order at the schema level', () => {
  const merchantIdPath = Payment.schema.path('merchantId') as unknown as { options: { ref?: string } };
  const orderIdPath = Payment.schema.path('orderId') as unknown as { options: { ref?: string } };
  assert.strictEqual(merchantIdPath.options.ref, 'Merchant');
  assert.strictEqual(orderIdPath.options.ref, 'Order');
});

test('AuditEvent: rejects bad eventType/actor.type, accepts minimal valid event', () => {
  const bad = new AuditEvent({
    merchantId: oid(),
    eventType: 'NOT_AN_EVENT',
    actor: { type: 'NOT_AN_ACTOR' },
    summary: 'x',
    metadata: {},
  });
  const err = bad.validateSync();
  assert.ok(err?.errors.eventType);
  assert.ok(err?.errors['actor.type']);

  const good = new AuditEvent({
    merchantId: oid(),
    eventType: 'INTENT_RECEIVED',
    actor: { type: 'CUSTOMER' },
    summary: 'Customer intent received',
    metadata: {},
  });
  assert.strictEqual(good.validateSync(), undefined);
});

test('Order: offerId has a unique index at the schema level', () => {
  const indexes = Order.schema.indexes();
  const offerIdIndex = indexes.find(([keys]) => Object.keys(keys).join(',') === 'offerId');
  assert.ok(offerIdIndex, 'expected an index on offerId');
  assert.strictEqual(offerIdIndex?.[1].unique, true);
});

test('PaymentAuthorization: rejects missing required fields', () => {
  const doc = new PaymentAuthorization({});
  const err = doc.validateSync();
  assert.ok(err?.errors.merchantId);
  assert.ok(err?.errors.customerRef);
  assert.ok(err?.errors.authorizationId);
  assert.ok(err?.errors.agentId);
  assert.ok(err?.errors.maxAmount);
  assert.ok(err?.errors.currency);
  assert.ok(err?.errors.expiresAt);
  assert.ok(err?.errors.signature);
});

test('PaymentAuthorization: requires at least one allowedMerchantId', () => {
  const doc = new PaymentAuthorization({
    merchantId: oid(),
    customerRef: 'cust-1',
    authorizationId: 'auth_1',
    agentId: 'sellos-negotiation-agent-v1',
    allowedMerchantIds: [],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60_000),
    signature: 'deadbeef',
  });
  assert.ok(doc.validateSync()?.errors.allowedMerchantIds);
});

test('PaymentAuthorization: accepts a valid document and defaults status to ACTIVE', () => {
  const doc = new PaymentAuthorization({
    merchantId: oid(),
    customerRef: 'cust-1',
    authorizationId: 'auth_1',
    agentId: 'sellos-negotiation-agent-v1',
    allowedMerchantIds: [oid()],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60_000),
    signature: 'deadbeef',
  });
  assert.strictEqual(doc.validateSync(), undefined);
  assert.strictEqual(doc.status, 'ACTIVE');
});

test('PaymentAuthorization: rejects a bad status enum', () => {
  const doc = new PaymentAuthorization({
    merchantId: oid(),
    customerRef: 'cust-1',
    authorizationId: 'auth_1',
    agentId: 'sellos-negotiation-agent-v1',
    allowedMerchantIds: [oid()],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60_000),
    signature: 'deadbeef',
    status: 'NOT_A_STATUS',
  });
  assert.ok(doc.validateSync()?.errors.status);
});

test('PaymentAuthorization: maxAmount is an integer minor currency unit — rejects fractions', () => {
  const doc = new PaymentAuthorization({
    merchantId: oid(),
    customerRef: 'cust-1',
    authorizationId: 'auth_1',
    agentId: 'sellos-negotiation-agent-v1',
    allowedMerchantIds: [oid()],
    maxAmount: 500000.5,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60_000),
    signature: 'deadbeef',
  });
  assert.ok(doc.validateSync()?.errors.maxAmount);
});

test('PaymentAuthorization: authorizationId has a unique index', () => {
  const indexes = PaymentAuthorization.schema.indexes();
  const authIdIndex = indexes.find(([keys]) => Object.keys(keys).join(',') === 'authorizationId');
  assert.ok(authIdIndex, 'expected an index on authorizationId');
  assert.strictEqual(authIdIndex?.[1].unique, true);
});

test('MerchantPolicy: isActive has a partial unique index scoped to merchantId', () => {
  const indexes = MerchantPolicy.schema.indexes();
  const activeIndex = indexes.find(([keys]) => Object.keys(keys).join(',') === 'merchantId,isActive');
  assert.ok(activeIndex, 'expected a compound index on merchantId+isActive');
  assert.strictEqual(activeIndex?.[1].unique, true);
  assert.deepStrictEqual(activeIndex?.[1].partialFilterExpression, { isActive: true });
});
