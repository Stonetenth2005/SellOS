import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { MERCHANT_A_SEED, MERCHANT_B_SEED } from './seed-data';
import type { findBestMatchingProduct as FindFn } from '../services/catalog-search.service';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { MerchantPolicy as MerchantPolicyModel } from '../models/merchant-policy.model';
import type { Product as ProductModel } from '../models/product.model';

/**
 * Proves the demo catalogue (seed-data.ts) actually produces the intended
 * scenario properties against the REAL, unmodified findBestMatchingProduct —
 * not just informational seed-script logging. If seed data ever drifts
 * (a price/policy edit breaks a scenario's guarantee), this test fails
 * loudly rather than the demo silently misbehaving.
 */

let findBestMatchingProduct: typeof FindFn;
let Merchant: typeof MerchantModel;
let MerchantPolicy: typeof MerchantPolicyModel;
let Product: typeof ProductModel;

let merchantAId: Types.ObjectId;
let merchantBId: Types.ObjectId;
const skuToId = new Map<string, Types.ObjectId>();

before(async () => {
  const { connectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await connectTestDatabase('seed-data-scenarios');

  ({ findBestMatchingProduct } = await import('../services/catalog-search.service.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ MerchantPolicy } = await import('../models/merchant-policy.model.js'));
  ({ Product } = await import('../models/product.model.js'));

  // Load the REAL seed catalogue into the test database (not synthetic
  // fixtures) so this test proves the actual demo data, not a stand-in.
  for (const catalog of [MERCHANT_A_SEED, MERCHANT_B_SEED]) {
    const merchant = await Merchant.create(catalog.merchant);
    await MerchantPolicy.create({ merchantId: merchant._id, ...catalog.policy });
    for (const seed of catalog.products) {
      const product = await Product.create({
        merchantId: merchant._id,
        sku: seed.sku,
        name: seed.name,
        description: seed.description,
        category: seed.category,
        attributes: seed.attributes,
        price: seed.price,
        cost: seed.cost,
        inventory: seed.inventory,
        isActive: seed.isActive,
      });
      skuToId.set(seed.sku, product._id as Types.ObjectId);
    }
    if (catalog === MERCHANT_A_SEED) merchantAId = merchant._id as Types.ObjectId;
    if (catalog === MERCHANT_B_SEED) merchantBId = merchant._id as Types.ObjectId;
  }

  // Resolve every product's complementary/substitute relationships by SKU —
  // mirrors seed.ts's own resolveProductRelationships exactly.
  for (const catalog of [MERCHANT_A_SEED, MERCHANT_B_SEED]) {
    for (const seed of catalog.products) {
      await Product.updateOne(
        { _id: skuToId.get(seed.sku) },
        {
          $set: {
            complementaryProducts: seed.complementarySkus.map((sku) => skuToId.get(sku)),
            substituteProducts: seed.substituteSkus.map((sku) => skuToId.get(sku)),
          },
        },
      );
    }
  }
});

after(async () => {
  const { disconnectTestDatabase } = await import('../services/__test-helpers__/db.js');
  await disconnectTestDatabase();
});

test('EXACT / CHEAP MATCH: "wireless earbuds" under ₹2,500 resolves comfortably, with no discount needed at all', async () => {
  const match = await findBestMatchingProduct({
    merchantId: merchantAId,
    query: 'wireless earbuds',
    maxBudget: 250000,
    quantity: 1,
    preferences: [],
  });
  // Both seeded earbuds products satisfy this budget outright (no negotiation
  // required) — the deterministic ranking picks the cheaper one, which is
  // correct, not pinned to a specific SKU here.
  assert.ok(match);
  assert.ok([skuToId.get('ACM-AUD-012')!.toString(), skuToId.get('ACM-AUD-013')!.toString()].includes(match!.productId.toString()));
  assert.ok(match!.price <= 250000);
});

test('SUBSTITUTION: "noise cancelling headphones" under ₹8,000 resolves the ACTIVE SoundMax substitute, never the inactive original', async () => {
  const match = await findBestMatchingProduct({
    merchantId: merchantAId,
    query: 'noise cancelling headphones',
    maxBudget: 800000,
    quantity: 1,
    preferences: [],
  });
  assert.strictEqual(match?.productId.toString(), skuToId.get('ACM-AUD-011')!.toString());
});

test('BUDGET FAILURE: "premium creator laptop" under ₹45,000 resolves NOTHING — mathematically impossible even at max discount', async () => {
  const match = await findBestMatchingProduct({
    merchantId: merchantAId,
    query: 'premium creator laptop',
    maxBudget: 4500000,
    quantity: 1,
    preferences: [],
  });
  assert.strictEqual(match, null);
});

test('OUT-OF-STOCK: an active product with zero inventory is never resolved', async () => {
  const match = await findBestMatchingProduct({
    merchantId: merchantAId,
    query: 'bass pro wireless headphones',
    maxBudget: 500000,
    quantity: 1,
    preferences: [],
  });
  assert.strictEqual(match, null);
});

test('MULTI-MERCHANT / TENANT ISOLATION: the same product name resolves to a DIFFERENT product per merchant', async () => {
  const fromA = await findBestMatchingProduct({
    merchantId: merchantAId,
    query: 'SoundMax Wireless Headphones',
    maxBudget: 500000,
    quantity: 1,
    preferences: [],
  });
  const fromB = await findBestMatchingProduct({
    merchantId: merchantBId,
    query: 'SoundMax Wireless Headphones',
    maxBudget: 500000,
    quantity: 1,
    preferences: [],
  });

  assert.strictEqual(fromA?.productId.toString(), skuToId.get('ACM-AUD-016')!.toString());
  assert.strictEqual(fromA?.price, 499900);
  assert.strictEqual(fromB?.price, 469900);
  assert.notStrictEqual(fromA?.productId.toString(), fromB?.productId.toString());
});

test('CROSS-SELL/BUNDLE catalogue wiring: the Premium Creator Laptop declares the Laptop Sleeve as complementary', async () => {
  const laptop = await Product.findById(skuToId.get('ACM-CMP-014'));
  assert.strictEqual(laptop?.complementaryProducts.length, 1);
  assert.strictEqual(laptop?.complementaryProducts[0].toString(), skuToId.get('ACM-ACC-018')!.toString());
});

test('NORMAL NEGOTIATION economics: Premium Wireless Headphones needs <5% discount to reach ₹4,800 (mathematically solvable)', async () => {
  const product = await Product.findById(skuToId.get('ACM-AUD-001'));
  const requiredDiscount = ((product!.price - 480000) / product!.price) * 100;
  assert.ok(requiredDiscount > 0 && requiredDiscount < 5, `expected a small positive discount under 5%, got ${requiredDiscount}`);
});
