import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import type { handleRazorpayWebhook as HandleFn } from './payment.controller';
import type { createOrderFixture as CreateOrderFixtureFn } from '../services/__test-helpers__/webhook.fixtures';

let handleRazorpayWebhook: typeof HandleFn;
let createOrderFixture: typeof CreateOrderFixtureFn;

before(async () => {
  const { connectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await connectTestDatabase('payment-controller');

  ({ handleRazorpayWebhook } = await import('./payment.controller.js'));
  ({ createOrderFixture } = await import('../services/__test-helpers__/webhook.fixtures.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await disconnectTestDatabase();
});

function buildRequest(rawBody: Buffer): Request {
  return { body: rawBody } as unknown as Request;
}

interface CapturedResponse {
  res: Response;
  statusCode?: number;
  body?: unknown;
}

function buildResponse(): CapturedResponse {
  const captured: CapturedResponse = {} as CapturedResponse;
  const res = {
    status(code: number) {
      captured.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      captured.body = payload;
      return res;
    },
  } as unknown as Response;
  captured.res = res;
  return captured;
}

test('handleRazorpayWebhook: acknowledges a supported event with 200', async () => {
  const order = await createOrderFixture();
  const body = Buffer.from(
    JSON.stringify({
      entity: 'event',
      event: 'payment.authorized',
      payload: {
        payment: {
          entity: {
            id: 'pay_CTRL_OK',
            order_id: order.razorpay!.orderId!,
            amount: 50000,
            currency: 'INR',
            method: 'card',
            captured: false,
          },
        },
      },
      created_at: 1700000006,
    }),
  );
  const captured = buildResponse();
  let nextCalled = false;

  await handleRazorpayWebhook(buildRequest(body), captured.res, () => {
    nextCalled = true;
  });

  assert.strictEqual(nextCalled, false);
  assert.strictEqual(captured.statusCode, 200);
  assert.deepStrictEqual(captured.body, { success: true, data: null });
});

test('handleRazorpayWebhook: acknowledges an unsupported event with 200', async () => {
  const body = Buffer.from(JSON.stringify({ entity: 'event', event: 'refund.created', payload: {} }));
  const captured = buildResponse();
  let nextCalled = false;

  await handleRazorpayWebhook(buildRequest(body), captured.res, () => {
    nextCalled = true;
  });

  assert.strictEqual(nextCalled, false);
  assert.strictEqual(captured.statusCode, 200);
  assert.deepStrictEqual(captured.body, { success: true, data: null });
});

test('handleRazorpayWebhook: responds 400 for a malformed supported-event payload, without calling next()', async () => {
  const body = Buffer.from(JSON.stringify({ entity: 'event', event: 'payment.captured', payload: {} }));
  const captured = buildResponse();
  let nextCalled = false;

  await handleRazorpayWebhook(buildRequest(body), captured.res, () => {
    nextCalled = true;
  });

  assert.strictEqual(nextCalled, false);
  assert.strictEqual(captured.statusCode, 400);
  assert.strictEqual((captured.body as { success: boolean }).success, false);
});

test('handleRazorpayWebhook: responds 404 when the referenced Order cannot be resolved', async () => {
  const body = Buffer.from(
    JSON.stringify({
      entity: 'event',
      event: 'payment.authorized',
      payload: {
        payment: {
          entity: {
            id: 'pay_CTRL_ORPHAN',
            order_id: 'order_DOES_NOT_EXIST',
            amount: 50000,
            currency: 'INR',
            method: 'card',
          },
        },
      },
    }),
  );
  const captured = buildResponse();
  let nextCalled = false;

  await handleRazorpayWebhook(buildRequest(body), captured.res, () => {
    nextCalled = true;
  });

  assert.strictEqual(nextCalled, false);
  assert.strictEqual(captured.statusCode, 404);
});
