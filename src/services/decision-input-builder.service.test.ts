import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { buildDecisionInput as BuildDecisionInputFn } from './decision-input-builder.service';
import type { DecisionInputAssemblyError as DecisionInputAssemblyErrorClass } from './decision-input-builder.errors';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { MerchantPolicy as MerchantPolicyModel } from '../models/merchant-policy.model';
import type { Product as ProductModel } from '../models/product.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Order as OrderModel } from '../models/order.model';
import type { Offer as OfferModel } from '../models/offer.model';

let buildDecisionInput: typeof BuildDecisionInputFn;
let DecisionInputAssemblyError: typeof DecisionInputAssemblyErrorClass;
let Merchant: typeof MerchantModel;
let MerchantPolicy: typeof MerchantPolicyModel;
let Product: typeof ProductModel;
let Customer: typeof CustomerModel;
let Order: typeof OrderModel;
let Offer: typeof OfferModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('decision-input-builder');

  ({ buildDecisionInput } = await import('./decision-input-builder.service.js'));
  ({ DecisionInputAssemblyError } = await import('./decision-input-builder.errors.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ MerchantPolicy } = await import('../models/merchant-policy.model.js'));
  ({ Product } = await import('../models/product.model.js'));
  ({ Customer } = await import('../models/customer.model.js'));
  ({ Order } = await import('../models/order.model.js'));
  ({ Offer } = await import('../models/offer.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

async function createMerchant(overrides: Partial<Parameters<typeof Merchant.create>[0]> = {}) {
  return Merchant.create({
    merchantCode: `merchant-${new Types.ObjectId().toString()}`,
    name: 'Test Merchant',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: true,
    ...overrides,
  });
}

async function createPolicy(merchantId: Types.ObjectId, overrides: Record<string, unknown> = {}) {
  return MerchantPolicy.create({
    merchantId,
    maxDiscountPercentage: 5,
    minMarginPercentage: 20,
    maxBundleSize: 3,
    maxOfferAmount: 5000000,
    maxTransactionValue: 10000000,
    allowedStrategies: ['DIRECT', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT', 'NONE'],
    requiresCustomerApproval: true,
    isActive: true,
    ...overrides,
  });
}

async function createProduct(merchantId: Types.ObjectId, overrides: Record<string, unknown> = {}) {
  return Product.create({
    merchantId,
    // The {merchantId, sku} unique index is sparse, but sparse only skips a
    // document missing ALL indexed fields — since merchantId is always
    // present, a sku-less product still indexes as {merchantId, sku: null},
    // which collides with any sibling sku-less product under the same
    // merchant. Assigning a unique sku per test product avoids tripping this
    // pre-existing schema quirk; not something to fix in product.model.ts here.
    sku: `sku-${new Types.ObjectId().toString()}`,
    name: 'Headphones',
    description: 'A product.',
    category: 'Audio',
    attributes: {},
    price: 100000,
    cost: 50000,
    inventory: { quantity: 40, trackInventory: true, lowStockThreshold: 10 },
    isActive: true,
    complementaryProducts: [],
    substituteProducts: [],
    ...overrides,
  });
}

async function createCustomer(merchantId: Types.ObjectId, overrides: Record<string, unknown> = {}) {
  return Customer.create({
    merchantId,
    customerRef: `cust-${new Types.ObjectId().toString()}`,
    displayName: 'Test Customer',
    ...overrides,
  });
}

test('assembles a DecisionInput with merchant, policy, and the requested product', async () => {
  const merchant = await createMerchant({ currency: 'INR', businessObjective: 'CLEAR_INVENTORY' });
  const policy = await createPolicy(merchant._id);
  const product = await createProduct(merchant._id, { name: 'Wireless Headphones', price: 499900, cost: 349900 });

  const input = await buildDecisionInput({
    merchantId: merchant._id,
    requestedItems: [{ productId: product._id, quantity: 2 }],
  });

  assert.strictEqual(input.merchantId.toString(), merchant._id.toString());
  assert.strictEqual(input.merchant.currency, 'INR');
  assert.strictEqual(input.merchant.businessObjective, 'CLEAR_INVENTORY');
  assert.strictEqual(input.policy.policyId.toString(), policy._id.toString());
  assert.strictEqual(input.policy.maxDiscountPercentage, 5);
  assert.strictEqual(input.requestedItems.length, 1);
  assert.strictEqual(input.requestedItems[0].quantity, 2);
  assert.strictEqual(input.products.length, 1);
  assert.strictEqual(input.products[0].name, 'Wireless Headphones');
  assert.strictEqual(input.products[0].price, 499900);
  assert.strictEqual(input.products[0].cost, 349900);
});

test('resolves complementary and substitute products into the flat products list', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const accessory = await createProduct(merchant._id, { name: 'Case' });
  const substitute = await createProduct(merchant._id, { name: 'Alternative Headphones' });
  const main = await createProduct(merchant._id, {
    name: 'Headphones',
    complementaryProducts: [accessory._id],
    substituteProducts: [substitute._id],
  });

  const input = await buildDecisionInput({
    merchantId: merchant._id,
    requestedItems: [{ productId: main._id, quantity: 1 }],
  });

  const names = input.products.map((p) => p.name).sort();
  assert.deepStrictEqual(names, ['Alternative Headphones', 'Case', 'Headphones']);
});

test('a complementary/substitute reference belonging to a different merchant is excluded, not fetched', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const otherMerchant = await createMerchant();
  const foreignProduct = await createProduct(otherMerchant._id, { name: 'Foreign Product' });
  const main = await createProduct(merchant._id, {
    name: 'Headphones',
    complementaryProducts: [foreignProduct._id],
  });

  const input = await buildDecisionInput({
    merchantId: merchant._id,
    requestedItems: [{ productId: main._id, quantity: 1 }],
  });

  assert.strictEqual(input.products.length, 1);
  assert.strictEqual(input.products[0].name, 'Headphones');
});

test('a requested product that does not exist is rejected with INVALID_PRODUCT_REFERENCE', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);

  await assert.rejects(
    () => buildDecisionInput({ merchantId: merchant._id, requestedItems: [{ productId: new Types.ObjectId(), quantity: 1 }] }),
    (err: unknown) => {
      assert.ok(err instanceof DecisionInputAssemblyError);
      assert.strictEqual(err.reason, 'INVALID_PRODUCT_REFERENCE');
      assert.strictEqual(err.statusCode, 400);
      return true;
    },
  );
});

test('a requested product belonging to a different merchant is rejected with INVALID_PRODUCT_REFERENCE', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const otherMerchant = await createMerchant();
  const foreignProduct = await createProduct(otherMerchant._id);

  await assert.rejects(
    () => buildDecisionInput({ merchantId: merchant._id, requestedItems: [{ productId: foreignProduct._id, quantity: 1 }] }),
    DecisionInputAssemblyError,
  );
});

test('an empty requestedItems array is rejected with EMPTY_REQUESTED_ITEMS', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);

  await assert.rejects(
    () => buildDecisionInput({ merchantId: merchant._id, requestedItems: [] }),
    (err: unknown) => {
      assert.ok(err instanceof DecisionInputAssemblyError);
      assert.strictEqual(err.reason, 'EMPTY_REQUESTED_ITEMS');
      return true;
    },
  );
});

test('a merchant with no active MerchantPolicy fails with a generic (non-client) error', async () => {
  const merchant = await createMerchant();
  const product = await createProduct(merchant._id);

  await assert.rejects(
    () => buildDecisionInput({ merchantId: merchant._id, requestedItems: [{ productId: product._id, quantity: 1 }] }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(!(err instanceof DecisionInputAssemblyError));
      return true;
    },
  );
});

test('a merchant that does not exist fails with a generic (non-client) error', async () => {
  await assert.rejects(
    () =>
      buildDecisionInput({
        merchantId: new Types.ObjectId(),
        requestedItems: [{ productId: new Types.ObjectId(), quantity: 1 }],
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(!(err instanceof DecisionInputAssemblyError));
      return true;
    },
  );
});

test('resolves an optional customer scoped to the merchant, with derived isRepeatCustomer', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id);
  const customer = await createCustomer(merchant._id, { displayName: 'Aisha', stats: { totalOrders: 3 } });

  const input = await buildDecisionInput({
    merchantId: merchant._id,
    requestedItems: [{ productId: product._id, quantity: 1 }],
    customerId: customer._id,
  });

  assert.strictEqual(input.customer?.customerId.toString(), customer._id.toString());
  assert.strictEqual(input.customer?.displayName, 'Aisha');
  assert.strictEqual(input.customer?.isRepeatCustomer, true);
});

test('a customerId belonging to a different merchant is rejected with CUSTOMER_NOT_FOUND', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id);
  const otherMerchant = await createMerchant();
  const foreignCustomer = await createCustomer(otherMerchant._id);

  await assert.rejects(
    () =>
      buildDecisionInput({
        merchantId: merchant._id,
        requestedItems: [{ productId: product._id, quantity: 1 }],
        customerId: foreignCustomer._id,
      }),
    (err: unknown) => {
      assert.ok(err instanceof DecisionInputAssemblyError);
      assert.strictEqual(err.reason, 'CUSTOMER_NOT_FOUND');
      return true;
    },
  );
});

test('derives recentPurchaseHistory from the customer\'s own recent Orders, scoped to the merchant', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id);
  const previouslyPurchased = await createProduct(merchant._id, { name: 'Previously Bought' });
  const customer = await createCustomer(merchant._id);
  const policy = await MerchantPolicy.findOne({ merchantId: merchant._id, isActive: true });

  await Offer.create({
    merchantId: merchant._id,
    customerId: customer._id,
    policyId: policy!._id,
    strategy: 'DIRECT',
    lineItems: [{ productId: previouslyPurchased._id, name: previouslyPurchased.name, quantity: 1, unitPrice: 100, unitCost: 50 }],
    originalAmount: 100,
    discountAmount: 0,
    finalAmount: 100,
    expectedMarginAmount: 50,
    expectedMarginPercent: 50,
    explanation: 'x',
    status: 'VALIDATED',
  }).then(async (offer) => {
    await Order.create({
      merchantId: merchant._id,
      customerId: customer._id,
      offerId: offer._id,
      lineItems: offer.lineItems,
      amount: 100,
      currency: 'INR',
    });
  });

  const input = await buildDecisionInput({
    merchantId: merchant._id,
    requestedItems: [{ productId: product._id, quantity: 1 }],
    customerId: customer._id,
  });

  assert.deepStrictEqual(
    input.customer?.recentPurchaseHistory?.map((id) => id.toString()),
    [previouslyPurchased._id.toString()],
  );
});

test('does not mutate the requestedItems array/objects it is given', async () => {
  const merchant = await createMerchant();
  await createPolicy(merchant._id);
  const product = await createProduct(merchant._id);
  const requestedItems = [{ productId: product._id, quantity: 1 }];
  const snapshot = JSON.parse(JSON.stringify(requestedItems));

  await buildDecisionInput({ merchantId: merchant._id, requestedItems });

  assert.deepStrictEqual(JSON.parse(JSON.stringify(requestedItems)), snapshot);
});
