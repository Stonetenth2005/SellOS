import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { verifyRazorpayWebhookSignature as VerifyFn } from './razorpay-webhook.middleware';

let verifyRazorpayWebhookSignature: typeof VerifyFn;
let webhookSecret: string;

// Env vars must be set, and the modules imported, before the test bodies run —
// env.config.ts reads them eagerly at import time via requireEnv.
before(async () => {
  process.env.MONGODB_URI ??= 'mongodb://localhost:27017/sellos-test';
  process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test_secret_for_middleware_tests';

  ({ verifyRazorpayWebhookSignature } = await import('./razorpay-webhook.middleware.js'));
  ({ razorpayWebhookSecret: webhookSecret } = (await import('../config/env.config.js')).env);
});

function sign(rawBody: string | Buffer): string {
  return crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
}

function buildRequest(rawBody: Buffer, signature?: string): Request {
  const headers: Record<string, string> = {};
  if (signature !== undefined) {
    headers['x-razorpay-signature'] = signature;
  }
  return { headers, body: rawBody } as unknown as Request;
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

test('Razorpay webhook signature: valid signature calls next() and does not respond', () => {
  const rawBody = Buffer.from(JSON.stringify({ event: 'payment.captured' }));
  const req = buildRequest(rawBody, sign(rawBody));
  const captured = buildResponse();
  let nextCalled = false;

  verifyRazorpayWebhookSignature(req, captured.res, () => {
    nextCalled = true;
  });

  assert.strictEqual(nextCalled, true);
  assert.strictEqual(captured.statusCode, undefined);
});

test('Razorpay webhook signature: invalid signature is rejected', () => {
  const rawBody = Buffer.from(JSON.stringify({ event: 'payment.captured' }));
  const wrongSignature = crypto.createHmac('sha256', 'not_the_real_secret').update(rawBody).digest('hex');
  const req = buildRequest(rawBody, wrongSignature);
  const captured = buildResponse();
  let nextCalled = false;

  verifyRazorpayWebhookSignature(req, captured.res, () => {
    nextCalled = true;
  });

  assert.strictEqual(nextCalled, false);
  assert.strictEqual(captured.statusCode, 400);
  assert.strictEqual((captured.body as { success: boolean }).success, false);
});

test('Razorpay webhook signature: missing signature header is rejected', () => {
  const rawBody = Buffer.from(JSON.stringify({ event: 'payment.captured' }));
  const req = buildRequest(rawBody, undefined);
  const captured = buildResponse();
  let nextCalled = false;

  verifyRazorpayWebhookSignature(req, captured.res, () => {
    nextCalled = true;
  });

  assert.strictEqual(nextCalled, false);
  assert.strictEqual(captured.statusCode, 400);
  assert.strictEqual((captured.body as { success: boolean }).success, false);
});

test('Razorpay webhook signature: signature computed from a modified payload is rejected', () => {
  const originalBody = Buffer.from(JSON.stringify({ event: 'payment.captured', amount: 100 }));
  const modifiedBody = Buffer.from(JSON.stringify({ event: 'payment.captured', amount: 999999 }));
  const req = buildRequest(modifiedBody, sign(originalBody));
  const captured = buildResponse();
  let nextCalled = false;

  verifyRazorpayWebhookSignature(req, captured.res, () => {
    nextCalled = true;
  });

  assert.strictEqual(nextCalled, false);
  assert.strictEqual(captured.statusCode, 400);
});

test('Razorpay webhook signature: verification uses the raw payload, not a re-stringified parsed object', () => {
  // Deliberately formatted so JSON.stringify(JSON.parse(rawBody)) would NOT
  // byte-for-byte match rawBody (extra whitespace + different key order).
  const rawBody = Buffer.from('{ "amount": 100,   "event": "payment.captured" }');
  const reserialized = Buffer.from(JSON.stringify(JSON.parse(rawBody.toString())));
  assert.notDeepStrictEqual(rawBody, reserialized, 'test fixture must differ from its re-stringified form');

  const req = buildRequest(rawBody, sign(rawBody));
  const captured = buildResponse();
  let nextCalled = false;

  verifyRazorpayWebhookSignature(req, captured.res, () => {
    nextCalled = true;
  });

  assert.strictEqual(nextCalled, true);
  assert.strictEqual(captured.statusCode, undefined);

  // A signature computed from the re-stringified body must NOT validate against
  // the original raw body — proving the raw bytes, not a reparsed copy, are hashed.
  const reqWithReserializedSignature = buildRequest(rawBody, sign(reserialized));
  const captured2 = buildResponse();
  let nextCalled2 = false;

  verifyRazorpayWebhookSignature(reqWithReserializedSignature, captured2.res, () => {
    nextCalled2 = true;
  });

  assert.strictEqual(nextCalled2, false);
  assert.strictEqual(captured2.statusCode, 400);
});
