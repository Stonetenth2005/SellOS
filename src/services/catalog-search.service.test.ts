import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { findBestMatchingProduct as FindFn, findBestMatchingProductAcrossMerchants as FindAcrossFn } from './catalog-search.service';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { MerchantPolicy as MerchantPolicyModel } from '../models/merchant-policy.model';
import type { Product as ProductModel } from '../models/product.model';

let findBestMatchingProduct: typeof FindFn;
let findBestMatchingProductAcrossMerchants: typeof FindAcrossFn;
let Merchant: typeof MerchantModel;
let MerchantPolicy: typeof MerchantPolicyModel;
let Product: typeof ProductModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('catalog-search-service');

  ({ findBestMatchingProduct, findBestMatchingProductAcrossMerchants } = await import('./catalog-search.service.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ MerchantPolicy } = await import('../models/merchant-policy.model.js'));
  ({ Product } = await import('../models/product.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

async function createMerchant(maxDiscountPercentage = 5) {
  const merchant = await Merchant.create({
    merchantCode: `merchant-${new Types.ObjectId().toString()}`,
    name: 'Test Merchant',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: true,
  });
  await MerchantPolicy.create({
    merchantId: merchant._id,
    maxDiscountPercentage,
    minMarginPercentage: 10,
    maxBundleSize: 3,
    maxOfferAmount: 5000000,
    maxTransactionValue: 10000000,
    allowedStrategies: ['DIRECT', 'DISCOUNT'],
    requiresCustomerApproval: false,
    isActive: true,
  });
  return merchant;
}

async function createProduct(merchantId: Types.ObjectId, overrides: Record<string, unknown> = {}) {
  return Product.create({
    merchantId,
    name: 'Premium Wireless Headphones',
    description: 'Over-ear wireless headphones with long battery life and active noise cancellation.',
    category: 'Audio',
    attributes: {},
    price: 499900,
    cost: 250000,
    inventory: { quantity: 20, trackInventory: true },
    isActive: true,
    complementaryProducts: [],
    substituteProducts: [],
    ...overrides,
  });
}

test('finds an exact-category product already within budget, needing no discount', async () => {
  const merchant = await createMerchant();
  const product = await createProduct(merchant._id, { price: 249900 });

  const match = await findBestMatchingProduct({
    merchantId: merchant._id,
    query: 'wireless headphones',
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.ok(match);
  assert.strictEqual(match?.productId.toString(), product._id.toString());
});

test('finds a product priced above budget when it fits within the merchant\'s allowed discount', async () => {
  const merchant = await createMerchant(5); // 5% max discount
  // 499900 -> 480000 requires ~3.98% discount, within the 5% cap.
  const product = await createProduct(merchant._id, { price: 499900 });

  const match = await findBestMatchingProduct({
    merchantId: merchant._id,
    query: 'wireless headphones',
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.ok(match);
  assert.strictEqual(match?.productId.toString(), product._id.toString());
});

test('excludes a product that would need MORE discount than the merchant policy allows', async () => {
  const merchant = await createMerchant(2); // only 2% max discount
  await createProduct(merchant._id, { price: 499900 }); // needs ~4% to reach 480000

  const match = await findBestMatchingProduct({
    merchantId: merchant._id,
    query: 'wireless headphones',
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.strictEqual(match, null);
});

test('returns null when nothing matches the query at all', async () => {
  const merchant = await createMerchant();
  await createProduct(merchant._id, { name: 'Aluminum Laptop Stand', description: 'A stand for laptops.', category: 'Accessories' });

  const match = await findBestMatchingProduct({
    merchantId: merchant._id,
    query: 'wireless headphones',
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.strictEqual(match, null);
});

test('excludes an inactive product even if it otherwise matches', async () => {
  const merchant = await createMerchant();
  await createProduct(merchant._id, { isActive: false, price: 249900 });

  const match = await findBestMatchingProduct({
    merchantId: merchant._id,
    query: 'wireless headphones',
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.strictEqual(match, null);
});

test('excludes a product without enough tracked inventory for the requested quantity', async () => {
  const merchant = await createMerchant();
  await createProduct(merchant._id, { price: 249900, inventory: { quantity: 1, trackInventory: true } });

  const match = await findBestMatchingProduct({
    merchantId: merchant._id,
    query: 'wireless headphones',
    maxBudget: 480000,
    quantity: 5,
    preferences: [],
  });

  assert.strictEqual(match, null);
});

test('never returns a fabricated field — only persisted catalogue data', async () => {
  const merchant = await createMerchant();
  const product = await createProduct(merchant._id, { price: 249900, name: 'Mid-Range Wireless Headphones' });

  const match = await findBestMatchingProduct({
    merchantId: merchant._id,
    query: 'wireless headphones',
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.strictEqual(match?.name, product.name);
  assert.strictEqual(match?.price, product.price);
});

test('among two equally-viable matches, prefers the one requiring less discount to reach budget', async () => {
  const merchant = await createMerchant(10);
  const cheaper = await createProduct(merchant._id, { sku: 'sku-cheaper', name: 'Mid-Range Wireless Headphones', price: 249900 });
  await createProduct(merchant._id, { sku: 'sku-pricier', name: 'Premium Wireless Headphones', price: 499900 });

  const match = await findBestMatchingProduct({
    merchantId: merchant._id,
    query: 'wireless headphones',
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.strictEqual(match?.productId.toString(), cheaper._id.toString());
});

test('a stated preference breaks a tie between two products requiring the same discount', async () => {
  const merchant = await createMerchant(10);
  const withoutPreference = await createProduct(merchant._id, {
    sku: 'sku-standard',
    name: 'Wireless Headphones Standard',
    description: 'Comfortable wireless headphones.',
    price: 300000,
  });
  const withPreference = await createProduct(merchant._id, {
    sku: 'sku-longlife',
    name: 'Wireless Headphones Long-Life',
    description: 'Wireless headphones with an exceptionally long battery life.',
    price: 300000,
  });

  const match = await findBestMatchingProduct({
    merchantId: merchant._id,
    query: 'wireless headphones',
    maxBudget: 480000,
    quantity: 1,
    preferences: ['long battery life'],
  });

  assert.strictEqual(match?.productId.toString(), withPreference._id.toString());
  assert.notStrictEqual(match?.productId.toString(), withoutPreference._id.toString());
});

// --- findBestMatchingProductAcrossMerchants -----------------------------------
//
// Each test uses a unique query marker embedded in its own products' names,
// since this whole file shares one DB connection across tests with no
// per-test cleanup — a cross-merchant search that scans every merchant would
// otherwise pick up unrelated products left behind by earlier tests.

function uniqueMarker(): string {
  return `Marker-${new Types.ObjectId().toString()}`;
}

test('cross-merchant: finds the matching product when only one merchant carries it', async () => {
  const marker = uniqueMarker();
  const merchant = await createMerchant();
  const product = await createProduct(merchant._id, { price: 249900, name: marker });

  const match = await findBestMatchingProductAcrossMerchants({
    query: marker,
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.ok(match);
  assert.strictEqual(match?.productId.toString(), product._id.toString());
  assert.strictEqual(match?.merchantId.toString(), merchant._id.toString());
});

test('cross-merchant: picks the globally best match across two different merchants, needing less discount', async () => {
  const marker = uniqueMarker();
  const cheaperMerchant = await createMerchant(10);
  const pricierMerchant = await createMerchant(10);
  const cheaper = await createProduct(cheaperMerchant._id, { sku: 'sku-cheaper-x', price: 249900, name: marker });
  await createProduct(pricierMerchant._id, { sku: 'sku-pricier-x', price: 499900, name: marker });

  const match = await findBestMatchingProductAcrossMerchants({
    query: marker,
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.strictEqual(match?.productId.toString(), cheaper._id.toString());
  assert.strictEqual(match?.merchantId.toString(), cheaperMerchant._id.toString());
});

test('cross-merchant: a merchant whose only matching product fails its own policy is excluded, another merchant still wins', async () => {
  const marker = uniqueMarker();
  const strictMerchant = await createMerchant(2); // only 2% max discount
  const lenientMerchant = await createMerchant(10);
  await createProduct(strictMerchant._id, { sku: 'sku-strict', price: 499900, name: marker }); // needs ~4%, fails the 2% cap
  const winning = await createProduct(lenientMerchant._id, { sku: 'sku-lenient', price: 499900, name: marker });

  const match = await findBestMatchingProductAcrossMerchants({
    query: marker,
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.strictEqual(match?.productId.toString(), winning._id.toString());
  assert.strictEqual(match?.merchantId.toString(), lenientMerchant._id.toString());
});

test('cross-merchant: a merchant with no active MerchantPolicy is skipped, not thrown for', async () => {
  const marker = uniqueMarker();
  const merchantWithoutPolicy = await Merchant.create({
    merchantCode: `merchant-${new Types.ObjectId().toString()}`,
    name: 'No Policy Merchant',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: true,
  });
  await Product.create({
    merchantId: merchantWithoutPolicy._id,
    name: marker,
    description: 'Should never be discoverable without an active policy.',
    category: 'Audio',
    attributes: {},
    price: 249900,
    cost: 100000,
    inventory: { quantity: 10, trackInventory: true },
    isActive: true,
    complementaryProducts: [],
    substituteProducts: [],
  });
  const merchant = await createMerchant();
  const product = await createProduct(merchant._id, { price: 249900, name: marker });

  const match = await findBestMatchingProductAcrossMerchants({
    query: marker,
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.strictEqual(match?.productId.toString(), product._id.toString());
});

test('cross-merchant: returns null when no active merchant has a qualifying match', async () => {
  const marker = uniqueMarker();
  const merchant = await createMerchant();
  await createProduct(merchant._id, { name: 'Aluminum Laptop Stand', description: 'A stand for laptops.', category: 'Accessories' });

  const match = await findBestMatchingProductAcrossMerchants({
    query: marker, // guaranteed not to match anything, including leftover data from other tests
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.strictEqual(match, null);
});

test('cross-merchant: an inactive merchant is never searched even if it has an active policy and a matching product', async () => {
  const marker = uniqueMarker();
  const merchant = await Merchant.create({
    merchantCode: `merchant-${new Types.ObjectId().toString()}`,
    name: 'Inactive Merchant',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: false,
  });
  await MerchantPolicy.create({
    merchantId: merchant._id,
    maxDiscountPercentage: 10,
    minMarginPercentage: 10,
    maxBundleSize: 3,
    maxOfferAmount: 5000000,
    maxTransactionValue: 10000000,
    allowedStrategies: ['DIRECT', 'DISCOUNT'],
    requiresCustomerApproval: false,
    isActive: true,
  });
  await createProduct(merchant._id, { price: 249900, name: marker });

  const match = await findBestMatchingProductAcrossMerchants({
    query: marker,
    maxBudget: 480000,
    quantity: 1,
    preferences: [],
  });

  assert.strictEqual(match, null);
});
