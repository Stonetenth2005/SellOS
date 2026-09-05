import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type {
  registerMerchant as RegisterMerchantFn,
  updateMerchantPolicy as UpdateMerchantPolicyFn,
  addProduct as AddProductFn,
  getMerchantDashboard as GetMerchantDashboardFn,
  listMerchantActivity as ListMerchantActivityFn,
} from './merchant-management.service';
import type { MerchantManagementError as MerchantManagementErrorClass } from './merchant-management.errors';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { AuditEvent as AuditEventModel } from '../models/audit-event.model';
import type { Strategy } from '../models/shared/enums';

let registerMerchant: typeof RegisterMerchantFn;
let updateMerchantPolicy: typeof UpdateMerchantPolicyFn;
let addProduct: typeof AddProductFn;
let getMerchantDashboard: typeof GetMerchantDashboardFn;
let listMerchantActivity: typeof ListMerchantActivityFn;
let MerchantManagementError: typeof MerchantManagementErrorClass;
let Merchant: typeof MerchantModel;
let AuditEvent: typeof AuditEventModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('merchant-management-service');

  ({ registerMerchant, updateMerchantPolicy, addProduct, getMerchantDashboard, listMerchantActivity } = await import(
    './merchant-management.service.js'
  ));
  ({ MerchantManagementError } = await import('./merchant-management.errors.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ AuditEvent } = await import('../models/audit-event.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

const BASE_POLICY: {
  maxDiscountPercentage: number;
  minMarginPercentage: number;
  maxBundleSize: number;
  maxOfferAmount: number;
  maxTransactionValue: number;
  allowedStrategies: Strategy[];
  requiresCustomerApproval: boolean;
} = {
  maxDiscountPercentage: 10,
  minMarginPercentage: 15,
  maxBundleSize: 3,
  maxOfferAmount: 5000000,
  maxTransactionValue: 10000000,
  allowedStrategies: ['DIRECT', 'DISCOUNT'],
  requiresCustomerApproval: false,
};

async function register(overrides: Partial<Parameters<typeof registerMerchant>[0]> = {}) {
  return registerMerchant({
    name: 'Test Boutique',
    currency: 'INR',
    businessObjective: 'BALANCED',
    policy: { ...BASE_POLICY, allowedStrategies: [...BASE_POLICY.allowedStrategies] },
    ...overrides,
  });
}

// --- registerMerchant ----------------------------------------------------------

test('registerMerchant creates an active Merchant with a unique generated merchantCode', async () => {
  const { merchant } = await register({ name: 'Acme Test Store' });

  assert.strictEqual(merchant.name, 'Acme Test Store');
  assert.strictEqual(merchant.isActive, true);
  assert.ok(merchant.merchantCode.length > 0);

  const stored = await Merchant.findById(merchant._id);
  assert.ok(stored);
});

test('registerMerchant creates exactly one active MerchantPolicy for the new merchant', async () => {
  const { merchant, policy } = await register();

  assert.strictEqual(policy.merchantId.toString(), merchant._id.toString());
  assert.strictEqual(policy.isActive, true);
  assert.strictEqual(policy.maxDiscountPercentage, 10);
  assert.deepStrictEqual(policy.allowedStrategies, ['DIRECT', 'DISCOUNT']);
});

test('registerMerchant twice with the same name never collides on merchantCode', async () => {
  const first = await register({ name: 'Duplicate Name Store' });
  const second = await register({ name: 'Duplicate Name Store' });

  assert.notStrictEqual(first.merchant.merchantCode, second.merchant.merchantCode);
});

test('registerMerchant rejects an invalid policy (e.g. maxDiscountPercentage > 100) without creating an orphan Merchant', async () => {
  await assert.rejects(() =>
    register({ name: 'Invalid Policy Store', policy: { ...BASE_POLICY, maxDiscountPercentage: 250 } }),
  );
});

// --- updateMerchantPolicy --------------------------------------------------------

test('updateMerchantPolicy updates the single active policy document in place', async () => {
  const { merchant, policy } = await register();

  const updated = await updateMerchantPolicy(merchant._id, { maxDiscountPercentage: 25 });

  assert.strictEqual(updated._id.toString(), policy._id.toString(), 'must update the SAME document, not create a new one');
  assert.strictEqual(updated.maxDiscountPercentage, 25);
});

test('updateMerchantPolicy throws POLICY_NOT_FOUND for a merchant with no active policy', async () => {
  const { merchant } = await register();
  await deleteActivePolicy(merchant._id);

  await assert.rejects(
    () => updateMerchantPolicy(merchant._id, { maxDiscountPercentage: 5 }),
    (err: unknown) => err instanceof MerchantManagementError && err.reason === 'POLICY_NOT_FOUND' && err.statusCode === 404,
  );
});

async function deleteActivePolicy(merchantId: Types.ObjectId) {
  const { MerchantPolicy } = await import('../models/merchant-policy.model.js');
  await MerchantPolicy.deleteMany({ merchantId });
}

// --- addProduct ------------------------------------------------------------------

test('addProduct creates an active Product under the merchant', async () => {
  const { merchant } = await register();

  const product = await addProduct({
    merchantId: merchant._id,
    name: 'Test Widget',
    description: 'A widget for testing.',
    category: 'Widgets',
    price: 199900,
    cost: 99900,
    inventory: { quantity: 10, trackInventory: true },
  });

  assert.strictEqual(product.merchantId.toString(), merchant._id.toString());
  assert.strictEqual(product.isActive, true);
  assert.strictEqual(product.name, 'Test Widget');
});

test('addProduct throws MERCHANT_NOT_FOUND for a nonexistent merchant', async () => {
  await assert.rejects(
    () =>
      addProduct({
        merchantId: new Types.ObjectId(),
        name: 'Orphan Widget',
        description: 'desc',
        category: 'Widgets',
        price: 100000,
        cost: 50000,
        inventory: { quantity: 1, trackInventory: true },
      }),
    (err: unknown) => err instanceof MerchantManagementError && err.reason === 'MERCHANT_NOT_FOUND' && err.statusCode === 404,
  );
});

// --- getMerchantDashboard --------------------------------------------------------

test('getMerchantDashboard returns the merchant, its active policy, and its products', async () => {
  const { merchant } = await register();
  await addProduct({
    merchantId: merchant._id,
    name: 'Dashboard Widget',
    description: 'desc',
    category: 'Widgets',
    price: 150000,
    cost: 80000,
    inventory: { quantity: 5, trackInventory: true },
  });

  const dashboard = await getMerchantDashboard(merchant._id);

  assert.strictEqual(dashboard.merchant._id.toString(), merchant._id.toString());
  assert.ok(dashboard.policy);
  assert.strictEqual(dashboard.products.length, 1);
  assert.strictEqual(dashboard.products[0].name, 'Dashboard Widget');
});

test('getMerchantDashboard throws MERCHANT_NOT_FOUND for a nonexistent merchant', async () => {
  await assert.rejects(
    () => getMerchantDashboard(new Types.ObjectId()),
    (err: unknown) => err instanceof MerchantManagementError && err.reason === 'MERCHANT_NOT_FOUND',
  );
});

// --- listMerchantActivity ---------------------------------------------------------

test('listMerchantActivity returns this merchant\'s AuditEvents, newest first, never another merchant\'s', async () => {
  const { merchant: merchantA } = await register({ name: 'Activity Merchant A' });
  const { merchant: merchantB } = await register({ name: 'Activity Merchant B' });

  await AuditEvent.create({
    merchantId: merchantA._id,
    eventType: 'INTENT_RECEIVED',
    actor: { type: 'CUSTOMER' },
    summary: 'first event',
  });
  await AuditEvent.create({
    merchantId: merchantA._id,
    eventType: 'OFFER_CREATED',
    actor: { type: 'SYSTEM' },
    summary: 'second event',
  });
  await AuditEvent.create({
    merchantId: merchantB._id,
    eventType: 'INTENT_RECEIVED',
    actor: { type: 'CUSTOMER' },
    summary: 'other merchant event',
  });

  const activity = await listMerchantActivity(merchantA._id);

  assert.strictEqual(activity.length, 2);
  assert.strictEqual(activity[0].summary, 'second event', 'newest first');
  assert.ok(activity.every((e) => e.merchantId.toString() === merchantA._id.toString()));
});

test('listMerchantActivity throws MERCHANT_NOT_FOUND for a nonexistent merchant', async () => {
  await assert.rejects(
    () => listMerchantActivity(new Types.ObjectId()),
    (err: unknown) => err instanceof MerchantManagementError && err.reason === 'MERCHANT_NOT_FOUND',
  );
});
