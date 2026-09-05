import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import type {
  createRegisterMerchantController as CreateRegisterFn,
  createUpdateMerchantPolicyController as CreateUpdatePolicyFn,
  createAddProductController as CreateAddProductFn,
  createGetMerchantDashboardController as CreateGetDashboardFn,
  createGetMerchantActivityController as CreateGetActivityFn,
} from './merchant.controller';
import type { registerMerchant as RegisterMerchantFn } from '../services/merchant-management.service';
import type { AuditEvent as AuditEventModel } from '../models/audit-event.model';

let createRegisterMerchantController: typeof CreateRegisterFn;
let createUpdateMerchantPolicyController: typeof CreateUpdatePolicyFn;
let createAddProductController: typeof CreateAddProductFn;
let createGetMerchantDashboardController: typeof CreateGetDashboardFn;
let createGetMerchantActivityController: typeof CreateGetActivityFn;
let registerMerchant: typeof RegisterMerchantFn;
let AuditEvent: typeof AuditEventModel;

before(async () => {
  const { connectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await connectTestDatabase('merchant-controller');

  ({
    createRegisterMerchantController,
    createUpdateMerchantPolicyController,
    createAddProductController,
    createGetMerchantDashboardController,
    createGetMerchantActivityController,
  } = await import('./merchant.controller.js'));
  ({ registerMerchant } = await import('../services/merchant-management.service.js'));
  ({ AuditEvent } = await import('../models/audit-event.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await disconnectTestDatabase();
});

const VALID_POLICY = {
  maxDiscountPercentage: 10,
  minMarginPercentage: 15,
  maxBundleSize: 3,
  maxOfferAmount: 5000000,
  maxTransactionValue: 10000000,
  allowedStrategies: ['DIRECT', 'DISCOUNT'],
  requiresCustomerApproval: false,
};

async function registerTestMerchant() {
  return registerMerchant({
    name: 'Controller Test Store',
    currency: 'INR',
    businessObjective: 'BALANCED',
    policy: { ...VALID_POLICY, allowedStrategies: [...VALID_POLICY.allowedStrategies] } as never,
  });
}

interface Captured {
  statusCode?: number;
  body?: unknown;
}

function buildRequest(params: Record<string, string> = {}, body: unknown = {}): Request {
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

// --- POST /merchants -----------------------------------------------------------

test('register controller: a valid request returns 201 with the merchant and policy, never merchantCode collision fields exposed oddly', async () => {
  const controller = createRegisterMerchantController();
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({}, { name: 'My New Store', currency: 'INR', businessObjective: 'BALANCED', policy: VALID_POLICY }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 201);
  const body = captured.body as { success: boolean; data: { merchant: Record<string, unknown>; policy: Record<string, unknown> } };
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.data.merchant.name, 'My New Store');
  assert.strictEqual(body.data.policy.maxDiscountPercentage, 10);
});

test('register controller: rejects a missing name with 400', async () => {
  const controller = createRegisterMerchantController();
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({}, { currency: 'INR', businessObjective: 'BALANCED', policy: VALID_POLICY }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 400);
});

test('register controller: rejects an invalid businessObjective with 400', async () => {
  const controller = createRegisterMerchantController();
  const { res, captured } = buildResponse();

  await controller(
    buildRequest({}, { name: 'Bad Store', currency: 'INR', businessObjective: 'NOT_A_REAL_OBJECTIVE', policy: VALID_POLICY }),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 400);
});

test('register controller: rejects a policy with an invalid strategy with 400', async () => {
  const controller = createRegisterMerchantController();
  const { res, captured } = buildResponse();

  await controller(
    buildRequest(
      {},
      { name: 'Bad Policy Store', currency: 'INR', businessObjective: 'BALANCED', policy: { ...VALID_POLICY, allowedStrategies: ['NOT_A_STRATEGY'] } },
    ),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 400);
});

// --- PATCH /merchants/:merchantId/policy ------------------------------------------

test('update policy controller: a valid partial update returns 200 with the updated policy', async () => {
  const { merchant } = await registerTestMerchant();
  const controller = createUpdateMerchantPolicyController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ merchantId: merchant._id.toString() }, { maxDiscountPercentage: 30 }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 200);
  const body = captured.body as { data: { policy: { maxDiscountPercentage: number } } };
  assert.strictEqual(body.data.policy.maxDiscountPercentage, 30);
});

test('update policy controller: rejects a malformed merchantId with 400', async () => {
  const controller = createUpdateMerchantPolicyController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ merchantId: 'not-an-id' }, { maxDiscountPercentage: 30 }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
});

test('update policy controller: rejects an empty body with 400', async () => {
  const { merchant } = await registerTestMerchant();
  const controller = createUpdateMerchantPolicyController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ merchantId: merchant._id.toString() }, {}), res, () => undefined);

  assert.strictEqual(captured.statusCode, 400);
});

test('update policy controller: an unknown merchant returns 404', async () => {
  const controller = createUpdateMerchantPolicyController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ merchantId: new Types.ObjectId().toString() }, { maxDiscountPercentage: 30 }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 404);
});

// --- POST /merchants/:merchantId/products ---------------------------------------

test('add product controller: a valid request returns 201 with the created product', async () => {
  const { merchant } = await registerTestMerchant();
  const controller = createAddProductController();
  const { res, captured } = buildResponse();

  await controller(
    buildRequest(
      { merchantId: merchant._id.toString() },
      { name: 'Widget', description: 'A widget.', category: 'Widgets', price: 100000, cost: 50000, inventory: { quantity: 5, trackInventory: true } },
    ),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 201);
  const body = captured.body as { data: { product: { name: string; price: number } } };
  assert.strictEqual(body.data.product.name, 'Widget');
  assert.strictEqual(body.data.product.price, 100000);
});

test('add product controller: rejects a negative price with 400', async () => {
  const { merchant } = await registerTestMerchant();
  const controller = createAddProductController();
  const { res, captured } = buildResponse();

  await controller(
    buildRequest(
      { merchantId: merchant._id.toString() },
      { name: 'Widget', description: 'A widget.', category: 'Widgets', price: -5, cost: 50000, inventory: { quantity: 5, trackInventory: true } },
    ),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 400);
});

test('add product controller: an unknown merchant returns 404', async () => {
  const controller = createAddProductController();
  const { res, captured } = buildResponse();

  await controller(
    buildRequest(
      { merchantId: new Types.ObjectId().toString() },
      { name: 'Widget', description: 'A widget.', category: 'Widgets', price: 100000, cost: 50000, inventory: { quantity: 5, trackInventory: true } },
    ),
    res,
    () => undefined,
  );

  assert.strictEqual(captured.statusCode, 404);
});

// --- GET /merchants/:merchantId -------------------------------------------------

test('dashboard controller: returns merchant, policy, and products together', async () => {
  const { merchant } = await registerTestMerchant();
  const addController = createAddProductController();
  await addController(
    buildRequest(
      { merchantId: merchant._id.toString() },
      { name: 'Dashboard Item', description: 'desc', category: 'Cat', price: 100000, cost: 50000, inventory: { quantity: 5, trackInventory: true } },
    ),
    buildResponse().res,
    () => undefined,
  );

  const controller = createGetMerchantDashboardController();
  const { res, captured } = buildResponse();
  await controller(buildRequest({ merchantId: merchant._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 200);
  const body = captured.body as { data: { merchant: { name: string }; policy: unknown; products: unknown[] } };
  assert.strictEqual(body.data.merchant.name, 'Controller Test Store');
  assert.ok(body.data.policy);
  assert.strictEqual(body.data.products.length, 1);
});

test('dashboard controller: an unknown merchant returns 404', async () => {
  const controller = createGetMerchantDashboardController();
  const { res, captured } = buildResponse();

  await controller(buildRequest({ merchantId: new Types.ObjectId().toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 404);
});

// --- GET /merchants/:merchantId/activity ----------------------------------------

test('activity controller: returns this merchant\'s events, never another merchant\'s', async () => {
  const { merchant } = await registerTestMerchant();
  const { merchant: otherMerchant } = await registerTestMerchant();
  await AuditEvent.create({ merchantId: merchant._id, eventType: 'INTENT_RECEIVED', actor: { type: 'CUSTOMER' }, summary: 'mine' });
  await AuditEvent.create({ merchantId: otherMerchant._id, eventType: 'INTENT_RECEIVED', actor: { type: 'CUSTOMER' }, summary: 'not mine' });

  const controller = createGetMerchantActivityController();
  const { res, captured } = buildResponse();
  await controller(buildRequest({ merchantId: merchant._id.toString() }), res, () => undefined);

  assert.strictEqual(captured.statusCode, 200);
  const body = captured.body as { data: { activity: Array<{ summary: string }> } };
  assert.strictEqual(body.data.activity.length, 1);
  assert.strictEqual(body.data.activity[0].summary, 'mine');
});
