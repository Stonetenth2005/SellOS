import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { confirmOrderPaid as ConfirmFn } from './order.service';
import type { WebhookProcessingError as WebhookProcessingErrorClass } from './webhook.errors';
import type { createOrderFixture as CreateOrderFixtureFn } from './__test-helpers__/webhook.fixtures';
import type { Order as OrderModel } from '../models/order.model';

let confirmOrderPaid: typeof ConfirmFn;
let WebhookProcessingError: typeof WebhookProcessingErrorClass;
let createOrderFixture: typeof CreateOrderFixtureFn;
let Order: typeof OrderModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('order-service');

  ({ confirmOrderPaid } = await import('./order.service.js'));
  ({ WebhookProcessingError } = await import('./webhook.errors.js'));
  ({ createOrderFixture } = await import('./__test-helpers__/webhook.fixtures.js'));
  ({ Order } = await import('../models/order.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

test('confirmOrderPaid: transitions a CREATED order to CONFIRMED/CAPTURED', async () => {
  const order = await createOrderFixture();

  const { order: confirmed, alreadyConfirmed } = await confirmOrderPaid({
    razorpayOrderId: order.razorpay!.orderId!,
    razorpayPaymentId: 'pay_CONFIRM0001',
  });

  assert.strictEqual(alreadyConfirmed, false);
  assert.strictEqual(confirmed.orderStatus, 'CONFIRMED');
  assert.strictEqual(confirmed.paymentStatus, 'CAPTURED');
  assert.strictEqual(confirmed.razorpay?.paymentId, 'pay_CONFIRM0001');
});

test('confirmOrderPaid: a duplicate delivery on an already-CONFIRMED order is an idempotent no-op', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;

  await confirmOrderPaid({ razorpayOrderId, razorpayPaymentId: 'pay_DUP0001' });
  const second = await confirmOrderPaid({ razorpayOrderId, razorpayPaymentId: 'pay_DUP0001' });

  assert.strictEqual(second.alreadyConfirmed, true);
  assert.strictEqual(second.order.orderStatus, 'CONFIRMED');

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CONFIRMED');
});

test('confirmOrderPaid: a FULFILLED order is treated as an idempotent duplicate, not re-confirmed', async () => {
  const order = await createOrderFixture({ orderStatus: 'FULFILLED' });

  const result = await confirmOrderPaid({ razorpayOrderId: order.razorpay!.orderId! });

  assert.strictEqual(result.alreadyConfirmed, true);
  assert.strictEqual(result.order.orderStatus, 'FULFILLED');
});

test('confirmOrderPaid: a CANCELLED order raises a processing error instead of being confirmed', async () => {
  const order = await createOrderFixture({ orderStatus: 'CANCELLED' });

  await assert.rejects(
    () => confirmOrderPaid({ razorpayOrderId: order.razorpay!.orderId! }),
    (err: unknown) => err instanceof WebhookProcessingError && err.statusCode === 409,
  );

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CANCELLED');
});

test('confirmOrderPaid: no matching Order raises a processing error', async () => {
  await assert.rejects(
    () => confirmOrderPaid({ razorpayOrderId: 'order_DOES_NOT_EXIST' }),
    (err: unknown) => err instanceof WebhookProcessingError && err.statusCode === 404,
  );
});

test('confirmOrderPaid: concurrent duplicate deliveries confirm the order exactly once', async () => {
  const order = await createOrderFixture();
  const razorpayOrderId = order.razorpay!.orderId!;

  const [first, second] = await Promise.all([
    confirmOrderPaid({ razorpayOrderId, razorpayPaymentId: 'pay_RACE0001' }),
    confirmOrderPaid({ razorpayOrderId, razorpayPaymentId: 'pay_RACE0001' }),
  ]);

  const confirmedCount = [first, second].filter((r) => !r.alreadyConfirmed).length;
  assert.strictEqual(confirmedCount, 1, 'exactly one of the two concurrent calls should perform the confirmation');

  const stored = await Order.findById(order._id);
  assert.strictEqual(stored?.orderStatus, 'CONFIRMED');
});
