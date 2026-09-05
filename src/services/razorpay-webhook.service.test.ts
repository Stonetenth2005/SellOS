import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { processRazorpayWebhookEvent as ProcessFn } from './razorpay-webhook.service';
import type { WebhookProcessingError as WebhookProcessingErrorClass } from './webhook.errors';
import type { createOrderFixture as CreateOrderFixtureFn } from './__test-helpers__/webhook.fixtures';
import type { Order as OrderModel } from '../models/order.model';
import type { Payment as PaymentModel } from '../models/payment.model';

let processRazorpayWebhookEvent: typeof ProcessFn;
let WebhookProcessingError: typeof WebhookProcessingErrorClass;
let createOrderFixture: typeof CreateOrderFixtureFn;
let Order: typeof OrderModel;
let Payment: typeof PaymentModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('webhook-dispatcher');

  ({ processRazorpayWebhookEvent } = await import('./razorpay-webhook.service.js'));
  ({ WebhookProcessingError } = await import('./webhook.errors.js'));
  ({ createOrderFixture } = await import('./__test-helpers__/webhook.fixtures.js'));
  ({ Order } = await import('../models/order.model.js'));
  ({ Payment } = await import('../models/payment.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

// Envelope/entity shapes verified against Razorpay's documented sample
// payloads for each event (see docs/data-model.md §9).
function paymentAuthorizedBody(razorpayOrderId: string, paymentId: string): string {
  return JSON.stringify({
    entity: 'event',
    event: 'payment.authorized',
    contains: ['payment'],
    payload: {
      payment: {
        entity: {
          id: paymentId,
          entity: 'payment',
          amount: 50000,
          currency: 'INR',
          status: 'authorized',
          order_id: razorpayOrderId,
          method: 'card',
          captured: false,
          error_code: null,
          error_description: null,
          created_at: 1700000000,
        },
      },
    },
    created_at: 1700000006,
  });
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
          amount: 50000,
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

function paymentFailedBody(razorpayOrderId: string, paymentId: string): string {
  return JSON.stringify({
    entity: 'event',
    event: 'payment.failed',
    contains: ['payment'],
    payload: {
      payment: {
        entity: {
          id: paymentId,
          entity: 'payment',
          amount: 50000,
          currency: 'INR',
          status: 'failed',
          order_id: razorpayOrderId,
          method: 'netbanking',
          captured: false,
          error_code: 'BAD_REQUEST_ERROR',
          error_description: 'Payment failed',
          error_source: 'bank',
          error_step: 'payment_authorization',
          error_reason: 'payment_failed',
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
    contains: ['payment', 'order'],
    payload: {
      payment: {
        entity: {
          id: paymentId,
          entity: 'payment',
          amount: 50000,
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
      order: {
        entity: {
          id: razorpayOrderId,
          entity: 'order',
          amount: 50000,
          amount_paid: 50000,
          amount_due: 0,
          currency: 'INR',
          receipt: 'rcpt_1',
          status: 'paid',
          attempts: 1,
          created_at: 1699999000,
        },
      },
    },
    created_at: 1700000006,
  });
}

test('payment.authorized: creates a Payment as AUTHORIZED', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;

  const result = await processRazorpayWebhookEvent(paymentAuthorizedBody(razorpayOrderId, 'pay_E2E_AUTH'));

  assert.deepStrictEqual(result, { event: 'payment.authorized', processed: true });
  const payment = await Payment.findOne({ razorpayPaymentId: 'pay_E2E_AUTH' });
  assert.strictEqual(payment?.status, 'AUTHORIZED');
});

test('payment.captured: creates a Payment as CAPTURED with capturedAt', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;

  await processRazorpayWebhookEvent(paymentCapturedBody(razorpayOrderId, 'pay_E2E_CAP'));

  const payment = await Payment.findOne({ razorpayPaymentId: 'pay_E2E_CAP' });
  assert.strictEqual(payment?.status, 'CAPTURED');
  assert.ok(payment?.capturedAt instanceof Date);
});

test('payment.failed: creates a Payment as FAILED with failure diagnostics', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;

  await processRazorpayWebhookEvent(paymentFailedBody(razorpayOrderId, 'pay_E2E_FAIL'));

  const payment = await Payment.findOne({ razorpayPaymentId: 'pay_E2E_FAIL' });
  assert.strictEqual(payment?.status, 'FAILED');
  assert.strictEqual(payment?.failure?.code, 'BAD_REQUEST_ERROR');
  assert.strictEqual(payment?.failure?.description, 'Payment failed');
  assert.strictEqual(payment?.failure?.source, 'bank');
  assert.strictEqual(payment?.failure?.step, 'payment_authorization');
  assert.strictEqual(payment?.failure?.reason, 'payment_failed');
});

test('order.paid: confirms the business Order (sole authority)', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;

  await processRazorpayWebhookEvent(orderPaidBody(razorpayOrderId, 'pay_E2E_ORDERPAID'));

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CONFIRMED');
  assert.strictEqual(stored?.paymentStatus, 'CAPTURED');
  assert.strictEqual(stored?.razorpay?.paymentId, 'pay_E2E_ORDERPAID');
});

test('order.paid: a duplicate delivery does not re-run confirmation or duplicate the Payment', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;
  const body = orderPaidBody(razorpayOrderId, 'pay_E2E_DUP');

  await processRazorpayWebhookEvent(body);
  await processRazorpayWebhookEvent(body);

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CONFIRMED');
  const paymentCount = await Payment.countDocuments({ razorpayPaymentId: 'pay_E2E_DUP' });
  assert.strictEqual(paymentCount, 1);
});

test('arrival order: order.paid before payment.captured still confirms the Order and the Payment', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;
  const paymentId = 'pay_E2E_ORDER_FIRST';

  await processRazorpayWebhookEvent(orderPaidBody(razorpayOrderId, paymentId));
  await processRazorpayWebhookEvent(paymentCapturedBody(razorpayOrderId, paymentId));

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CONFIRMED');
  const payment = await Payment.findOne({ razorpayPaymentId: paymentId });
  assert.strictEqual(payment?.status, 'CAPTURED');
  const paymentCount = await Payment.countDocuments({ razorpayPaymentId: paymentId });
  assert.strictEqual(paymentCount, 1);
});

test('arrival order: payment.captured before order.paid does not confirm the Order prematurely', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;
  const paymentId = 'pay_E2E_CAPTURED_FIRST';

  await processRazorpayWebhookEvent(paymentCapturedBody(razorpayOrderId, paymentId));

  let stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CREATED');
  assert.strictEqual(stored?.paymentStatus, 'PENDING');

  await processRazorpayWebhookEvent(orderPaidBody(razorpayOrderId, paymentId));

  stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CONFIRMED');
});

test('arrival order: payment.failed -> payment.captured -> order.paid confirms via the successful attempt', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;

  await processRazorpayWebhookEvent(paymentFailedBody(razorpayOrderId, 'pay_E2E_RETRY_FAIL'));
  await processRazorpayWebhookEvent(paymentCapturedBody(razorpayOrderId, 'pay_E2E_RETRY_OK'));
  await processRazorpayWebhookEvent(orderPaidBody(razorpayOrderId, 'pay_E2E_RETRY_OK'));

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CONFIRMED');
  assert.strictEqual(stored?.razorpay?.paymentId, 'pay_E2E_RETRY_OK');

  const failedPayment = await Payment.findOne({ razorpayPaymentId: 'pay_E2E_RETRY_FAIL' });
  assert.strictEqual(failedPayment?.status, 'FAILED');
  const capturedPayment = await Payment.findOne({ razorpayPaymentId: 'pay_E2E_RETRY_OK' });
  assert.strictEqual(capturedPayment?.status, 'CAPTURED');
});

test('arrival order: order.paid then payment.failed for a different attempt leaves the Order confirmed', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;

  await processRazorpayWebhookEvent(orderPaidBody(razorpayOrderId, 'pay_E2E_WINNER'));
  await processRazorpayWebhookEvent(paymentFailedBody(razorpayOrderId, 'pay_E2E_LATE_FAIL'));

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CONFIRMED');
  const failedPayment = await Payment.findOne({ razorpayPaymentId: 'pay_E2E_LATE_FAIL' });
  assert.strictEqual(failedPayment?.status, 'FAILED');
});

test('order.paid against a CANCELLED Order is rejected as a state conflict', async () => {
  const order = await createOrderFixture({ orderStatus: 'CANCELLED' });
  const razorpayOrderId = order.razorpay!.orderId!;

  await assert.rejects(
    () => processRazorpayWebhookEvent(orderPaidBody(razorpayOrderId, 'pay_E2E_CANCELLED')),
    (err: unknown) => err instanceof WebhookProcessingError && err.statusCode === 409,
  );

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CANCELLED');
});

test('unsupported valid event is acknowledged without business processing', async () => {
  const body = JSON.stringify({
    entity: 'event',
    event: 'refund.created',
    contains: ['refund'],
    payload: {},
    created_at: 1700000006,
  });

  const result = await processRazorpayWebhookEvent(body);
  assert.deepStrictEqual(result, { event: 'refund.created', processed: false });
});

test('malformed payment.captured payload is rejected without mutating state', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;
  const body = JSON.stringify({
    entity: 'event',
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: 'pay_MALFORMED',
          order_id: razorpayOrderId,
          currency: 'INR',
          method: 'card',
          // amount deliberately missing
        },
      },
    },
    created_at: 1700000006,
  });

  await assert.rejects(() => processRazorpayWebhookEvent(body), WebhookProcessingError);
  const payment = await Payment.findOne({ razorpayPaymentId: 'pay_MALFORMED' });
  assert.strictEqual(payment, null);
});

test('malformed order.paid payload (missing order entity) is rejected without mutating the Order', async () => {
  const order = await createOrderFixture();
  const body = JSON.stringify({
    entity: 'event',
    event: 'order.paid',
    payload: {
      payment: {
        entity: {
          id: 'pay_SHOULD_NOT_APPLY',
          order_id: order.razorpay!.orderId!,
          amount: 50000,
          currency: 'INR',
          method: 'card',
          captured: true,
        },
      },
      // order entity deliberately missing
    },
    created_at: 1700000006,
  });

  await assert.rejects(() => processRazorpayWebhookEvent(body), WebhookProcessingError);
  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CREATED');
  const payment = await Payment.findOne({ razorpayPaymentId: 'pay_SHOULD_NOT_APPLY' });
  assert.strictEqual(payment, null);
});

test('malformed JSON body is rejected', async () => {
  await assert.rejects(() => processRazorpayWebhookEvent('not json'), WebhookProcessingError);
});
