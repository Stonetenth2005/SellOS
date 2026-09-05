import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import type {
  createIssueAuthorizationController as CreateIssueControllerFn,
  createGetActiveAuthorizationController as CreateGetActiveControllerFn,
} from './payment-authorization.controller';
import type { Merchant as MerchantModel } from '../models/merchant.model';

let createIssueAuthorizationController: typeof CreateIssueControllerFn;
let createGetActiveAuthorizationController: typeof CreateGetActiveControllerFn;
let Merchant: typeof MerchantModel;

const SECRET = 'test_agent_authorization_secret_for_controller_tests';

before(async () => {
  process.env.AGENT_AUTHORIZATION_SECRET = SECRET;
  const { connectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await connectTestDatabase('payment-authorization-controller');

  ({ createIssueAuthorizationController, createGetActiveAuthorizationController } = await import(
    './payment-authorization.controller.js'
  ));
  ({ Merchant } = await import('../models/merchant.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('../services/__test-helpers__/db.js');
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

function newCustomerRef() {
  return `cust-${new Types.ObjectId().toString()}`;
}

interface Captured {
  statusCode?: number;
  body?: unknown;
}

function buildRequest(params: Record<string, string>, body: unknown = {}): Request {
  return { params, body } as unknown as Request;
}

function buildResponse(): { res: Response; captured: Captured } {
  const captured: Captured = {};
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
  return { res, captured };
}

// --- issue authorization ------------------------------------------------------

test('issueAuthorization controller: a valid request returns 201 without ever exposing the signature', async () => {
  const merchant = await createMerchant();
  const customerRef = newCustomerRef();
  const controller = createIssueAuthorizationController({ resolveMerchantId: () => merchant._id });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({ customerRef }, { maxAmount: 500000, currency: 'INR', expiresInMinutes: 30 }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 201);
  const body = captured.body as { success: boolean; data: Record<string, unknown> };
  assert.strictEqual(body.success, true);
  assert.ok(typeof body.data.authorizationId === 'string' && (body.data.authorizationId as string).length > 0);
  assert.strictEqual(body.data.status, 'ACTIVE');
  assert.strictEqual(body.data.maxAmount, 500000);
  assert.strictEqual(body.data.currency, 'INR');
  assert.strictEqual(body.data.signature, undefined, 'signature must never be exposed via the API');
  assert.ok(!JSON.stringify(body).toLowerCase().includes('signature'));
});

test('issueAuthorization controller: rejects a missing/empty customerRef with 400', async () => {
  const merchant = await createMerchant();
  const controller = createIssueAuthorizationController({ resolveMerchantId: () => merchant._id });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({ customerRef: '' }, { maxAmount: 500000, currency: 'INR' }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 400);
});

test('issueAuthorization controller: rejects a missing/invalid maxAmount with 400', async () => {
  const merchant = await createMerchant();
  const controller = createIssueAuthorizationController({ resolveMerchantId: () => merchant._id });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({ customerRef: newCustomerRef() }, { maxAmount: -5, currency: 'INR' }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 400);
});

test('issueAuthorization controller: defaults expiresInMinutes to 60 when omitted', async () => {
  const merchant = await createMerchant();
  const controller = createIssueAuthorizationController({ resolveMerchantId: () => merchant._id });
  const { res, captured } = buildResponse();
  const before = Date.now();

  await controller(
    buildRequest({ customerRef: newCustomerRef() }, { maxAmount: 500000, currency: 'INR' }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 201);
  const body = captured.body as { data: { expiresAt: string } };
  const expiresAtMs = new Date(body.data.expiresAt).getTime();
  assert.ok(expiresAtMs >= before + 59 * 60 * 1000 && expiresAtMs <= before + 61 * 60 * 1000);
});

test('issueAuthorization controller: defaults allowedMerchantIds to every active merchant when omitted', async () => {
  const merchant = await createMerchant();
  const otherMerchant = await createMerchant();
  const controller = createIssueAuthorizationController({ resolveMerchantId: () => merchant._id });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({ customerRef: newCustomerRef() }, { maxAmount: 500000, currency: 'INR' }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 201);
  const body = captured.body as { data: { allowedMerchantIds: string[] } };
  // Asserted as a subset, not an exact set: this file shares one DB across
  // tests with no per-test cleanup, so an earlier test's own active Merchant
  // may legitimately still be present.
  assert.ok(body.data.allowedMerchantIds.includes(merchant._id.toString()));
  assert.ok(body.data.allowedMerchantIds.includes(otherMerchant._id.toString()));
});

test('issueAuthorization controller: rejects a non-array allowedMerchantIds with 400', async () => {
  const merchant = await createMerchant();
  const controller = createIssueAuthorizationController({ resolveMerchantId: () => merchant._id });
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({ customerRef: newCustomerRef() }, { allowedMerchantIds: merchant._id.toString(), maxAmount: 500000, currency: 'INR' }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 400);
});

// --- get active authorization --------------------------------------------------

test('getActiveAuthorization controller: returns 404 when no authorization exists', async () => {
  const controller = createGetActiveAuthorizationController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ customerRef: newCustomerRef() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 404);
});

test('getActiveAuthorization controller: returns the active authorization without its signature', async () => {
  const merchant = await createMerchant();
  const customerRef = newCustomerRef();
  const issueController = createIssueAuthorizationController({ resolveMerchantId: () => merchant._id });
  await issueController(
    buildRequest({ customerRef }, { maxAmount: 500000, currency: 'INR' }),
    buildResponse().res,
    () => undefined,
  );

  const getController = createGetActiveAuthorizationController();
  const { res, captured } = buildResponse();
  await getController(buildRequest({ customerRef }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 200);
  const body = captured.body as { success: boolean; data: Record<string, unknown> };
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.data.status, 'ACTIVE');
  assert.strictEqual(body.data.signature, undefined);
  assert.ok(!JSON.stringify(body).toLowerCase().includes('signature'));
});

test('getActiveAuthorization controller: is discoverable regardless of which merchant issued it (cross-merchant by design)', async () => {
  const merchant = await createMerchant();
  const customerRef = newCustomerRef();
  const issueController = createIssueAuthorizationController({ resolveMerchantId: () => merchant._id });
  await issueController(
    buildRequest({ customerRef }, { maxAmount: 500000, currency: 'INR' }),
    buildResponse().res,
    () => undefined,
  );

  // No resolveMerchantId dependency exists on the get-active controller at
  // all — a customer's authorization is looked up purely by customerRef,
  // since one authorization is meant to work across every merchant named in
  // its own allowedMerchantIds, not just the merchant that happened to issue it.
  const getController = createGetActiveAuthorizationController();
  const { res, captured } = buildResponse();
  await getController(buildRequest({ customerRef }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 200);
});

test('getActiveAuthorization controller: rejects a missing/empty customerRef with 400', async () => {
  const controller = createGetActiveAuthorizationController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ customerRef: '' }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
});
