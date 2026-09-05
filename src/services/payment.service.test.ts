import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type {
  mapRazorpayPaymentEntity as MapFn,
  extractFailureDiagnostics as ExtractFn,
  upsertPaymentFromWebhook as UpsertFn,
} from './payment.service';
import type { WebhookProcessingError as WebhookProcessingErrorClass } from './webhook.errors';
import type { Payment as PaymentModel } from '../models/payment.model';
import type { createOrderFixture as CreateOrderFixtureFn } from './__test-helpers__/webhook.fixtures';

let mapRazorpayPaymentEntity: typeof MapFn;
let extractFailureDiagnostics: typeof ExtractFn;
let upsertPaymentFromWebhook: typeof UpsertFn;
let WebhookProcessingError: typeof WebhookProcessingErrorClass;
let Payment: typeof PaymentModel;
let createOrderFixture: typeof CreateOrderFixtureFn;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('payment-service');

  ({ mapRazorpayPaymentEntity, extractFailureDiagnostics, upsertPaymentFromWebhook } = await import(
    './payment.service.js'
  ));
  ({ WebhookProcessingError } = await import('./webhook.errors.js'));
  ({ Payment } = await import('../models/payment.model.js'));
  ({ createOrderFixture } = await import('./__test-helpers__/webhook.fixtures.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

function samplePaymentEntity(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'pay_TEST0001',
    entity: 'payment',
    amount: 50000,
    currency: 'INR',
    status: 'captured',
    order_id: 'order_TEST0001',
    method: 'card',
    captured: true,
    error_code: null,
    error_description: null,
    created_at: 1700000000,
    ...overrides,
  };
}

test('mapRazorpayPaymentEntity: maps a valid entity', () => {
  const mapped = mapRazorpayPaymentEntity(samplePaymentEntity());
  assert.deepStrictEqual(mapped, {
    razorpayPaymentId: 'pay_TEST0001',
    razorpayOrderId: 'order_TEST0001',
    amount: 50000,
    currency: 'INR',
    method: 'CARD',
  });
});

test('mapRazorpayPaymentEntity: maps every supported Razorpay method', () => {
  const cases: Array<[string, string]> = [
    ['card', 'CARD'],
    ['netbanking', 'NETBANKING'],
    ['wallet', 'WALLET'],
    ['upi', 'UPI'],
    ['emi', 'EMI'],
  ];
  for (const [razorpayMethod, ourMethod] of cases) {
    const mapped = mapRazorpayPaymentEntity(samplePaymentEntity({ method: razorpayMethod }));
    assert.strictEqual(mapped.method, ourMethod);
  }
});

test('mapRazorpayPaymentEntity: rejects a missing entity', () => {
  assert.throws(() => mapRazorpayPaymentEntity(undefined), WebhookProcessingError);
  assert.throws(() => mapRazorpayPaymentEntity(null), WebhookProcessingError);
});

test('mapRazorpayPaymentEntity: rejects missing or invalid required fields', () => {
  assert.throws(() => mapRazorpayPaymentEntity(samplePaymentEntity({ id: undefined })), WebhookProcessingError);
  assert.throws(() => mapRazorpayPaymentEntity(samplePaymentEntity({ order_id: '' })), WebhookProcessingError);
  assert.throws(() => mapRazorpayPaymentEntity(samplePaymentEntity({ amount: 100.5 })), WebhookProcessingError);
  assert.throws(() => mapRazorpayPaymentEntity(samplePaymentEntity({ amount: '100' })), WebhookProcessingError);
  assert.throws(() => mapRazorpayPaymentEntity(samplePaymentEntity({ currency: 'inr' })), WebhookProcessingError);
  assert.throws(() => mapRazorpayPaymentEntity(samplePaymentEntity({ method: 'bitcoin' })), WebhookProcessingError);
  assert.throws(() => mapRazorpayPaymentEntity(samplePaymentEntity({ method: undefined })), WebhookProcessingError);
});

test('extractFailureDiagnostics: selects only the five known fields', () => {
  const failure = extractFailureDiagnostics(
    samplePaymentEntity({
      error_code: 'BAD_REQUEST_ERROR',
      error_description: 'The card has expired',
      error_source: 'customer',
      error_step: 'payment_authorization',
      error_reason: 'card_expired',
      extra_field_razorpay_might_add: 'must never leak into failure',
    }),
  );
  assert.deepStrictEqual(failure, {
    code: 'BAD_REQUEST_ERROR',
    description: 'The card has expired',
    source: 'customer',
    step: 'payment_authorization',
    reason: 'card_expired',
  });
});

test('extractFailureDiagnostics: returns undefined when there is nothing to report', () => {
  assert.strictEqual(extractFailureDiagnostics(samplePaymentEntity()), undefined);
});

test('upsertPaymentFromWebhook: creates a Payment as AUTHORIZED', async () => {
  const order = await createOrderFixture();

  const payment = await upsertPaymentFromWebhook({
    razorpayPaymentId: 'pay_AUTH0001',
    razorpayOrderId: order.razorpay!.orderId!,
    amount: 50000,
    currency: 'INR',
    method: 'CARD',
    status: 'AUTHORIZED',
  });

  assert.strictEqual(payment.status, 'AUTHORIZED');
  assert.strictEqual(payment.orderId.toString(), order._id.toString());
  assert.strictEqual(payment.merchantId.toString(), order.merchantId.toString());
  assert.strictEqual(payment.capturedAt, undefined);
});

test('upsertPaymentFromWebhook: creates a Payment as CAPTURED with capturedAt', async () => {
  const order = await createOrderFixture();
  const capturedAt = new Date();

  const payment = await upsertPaymentFromWebhook({
    razorpayPaymentId: 'pay_CAP0001',
    razorpayOrderId: order.razorpay!.orderId!,
    amount: 50000,
    currency: 'INR',
    method: 'CARD',
    status: 'CAPTURED',
    capturedAt,
  });

  assert.strictEqual(payment.status, 'CAPTURED');
  assert.strictEqual(payment.capturedAt?.getTime(), capturedAt.getTime());
});

test('upsertPaymentFromWebhook: creates a Payment as FAILED with diagnostics', async () => {
  const order = await createOrderFixture();

  const payment = await upsertPaymentFromWebhook({
    razorpayPaymentId: 'pay_FAIL0001',
    razorpayOrderId: order.razorpay!.orderId!,
    amount: 50000,
    currency: 'INR',
    method: 'UPI',
    status: 'FAILED',
    failure: { code: 'GATEWAY_ERROR', reason: 'payment_failed' },
  });

  assert.strictEqual(payment.status, 'FAILED');
  assert.strictEqual(payment.failure?.code, 'GATEWAY_ERROR');
  assert.strictEqual(payment.failure?.reason, 'payment_failed');
});

test('upsertPaymentFromWebhook: retried delivery of the same payment updates, never duplicates', async () => {
  const order = await createOrderFixture();
  const razorpayPaymentId = 'pay_RETRY0001';
  const razorpayOrderId = order.razorpay!.orderId!;

  await upsertPaymentFromWebhook({
    razorpayPaymentId,
    razorpayOrderId,
    amount: 50000,
    currency: 'INR',
    method: 'CARD',
    status: 'AUTHORIZED',
  });
  await upsertPaymentFromWebhook({
    razorpayPaymentId,
    razorpayOrderId,
    amount: 50000,
    currency: 'INR',
    method: 'CARD',
    status: 'AUTHORIZED',
  });

  const count = await Payment.countDocuments({ razorpayPaymentId });
  assert.strictEqual(count, 1);
});

test('upsertPaymentFromWebhook: multiple attempts for the same Razorpay order create separate Payment documents', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;

  await upsertPaymentFromWebhook({
    razorpayPaymentId: 'pay_ATTEMPT_A',
    razorpayOrderId,
    amount: 50000,
    currency: 'INR',
    method: 'CARD',
    status: 'FAILED',
    failure: { code: 'GATEWAY_ERROR' },
  });
  await upsertPaymentFromWebhook({
    razorpayPaymentId: 'pay_ATTEMPT_B',
    razorpayOrderId,
    amount: 50000,
    currency: 'INR',
    method: 'CARD',
    status: 'CAPTURED',
  });

  const count = await Payment.countDocuments({ razorpayOrderId });
  assert.strictEqual(count, 2);
});

test('upsertPaymentFromWebhook: rejects when no business Order matches the Razorpay order id', async () => {
  await assert.rejects(
    () =>
      upsertPaymentFromWebhook({
        razorpayPaymentId: 'pay_ORPHAN0001',
        razorpayOrderId: 'order_DOES_NOT_EXIST',
        amount: 50000,
        currency: 'INR',
        method: 'CARD',
        status: 'AUTHORIZED',
      }),
    WebhookProcessingError,
  );
});
