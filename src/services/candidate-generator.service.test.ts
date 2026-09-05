import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { generateCommercialCandidates } from './candidate-generator.service';
import { PRODUCT_SEEDS, MERCHANT_POLICY_SEED } from '../seed/seed-data';
import type { DecisionInput, DecisionPolicy, DecisionProduct } from '../types/decision-contract.types';

function buildPolicy(overrides: Partial<DecisionPolicy> = {}): DecisionPolicy {
  return {
    policyId: new Types.ObjectId(),
    maxDiscountPercentage: 5,
    minMarginPercentage: 20,
    maxBundleSize: 3,
    maxOfferAmount: 5000000,
    maxTransactionValue: 10000000,
    allowedStrategies: ['DIRECT', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT'],
    requiresCustomerApproval: true,
    ...overrides,
  };
}

function buildProduct(overrides: Partial<DecisionProduct> = {}): DecisionProduct {
  return {
    productId: new Types.ObjectId(),
    name: 'Base Product',
    category: 'General',
    attributes: {},
    price: 100000,
    cost: 50000,
    isActive: true,
    inventory: { quantity: 40, trackInventory: true, lowStockThreshold: 10 },
    complementaryProducts: [],
    substituteProducts: [],
    ...overrides,
  };
}

function buildDecisionInput(
  requestedItems: Array<{ productId: Types.ObjectId; quantity: number }>,
  products: DecisionProduct[],
  policyOverrides: Partial<DecisionPolicy> = {},
): DecisionInput {
  return {
    merchantId: new Types.ObjectId(),
    merchant: { businessObjective: 'BALANCED', currency: 'INR' },
    policy: buildPolicy(policyOverrides),
    requestedItems,
    products,
  };
}

function requestOf(product: DecisionProduct, quantity = 1) {
  return { productId: product.productId, quantity };
}

function findCandidates(candidates: ReturnType<typeof generateCommercialCandidates>, strategy: string) {
  return candidates.filter((c) => c.strategy === strategy);
}

// --- Cross-sell ---------------------------------------------------------------

test('cross-sell: a complementary product produces a CROSS_SELL candidate', () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([requestOf(main)], [main, accessory]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'CROSS_SELL');

  assert.strictEqual(candidates.length, 1);
  assert.deepStrictEqual(candidates[0].lineItems, [
    { productId: main.productId, quantity: 1 },
    { productId: accessory.productId, quantity: 1 },
  ]);
  assert.deepStrictEqual(candidates[0].sourceProductIds, [main.productId]);
  assert.deepStrictEqual(candidates[0].candidateProductIds, [accessory.productId]);
  assert.strictEqual(candidates[0].relationship, 'COMPLEMENTARY');
});

test('cross-sell: an inactive complementary product is excluded', () => {
  const accessory = buildProduct({ name: 'Case', isActive: false });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([requestOf(main)], [main, accessory]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'CROSS_SELL');

  assert.strictEqual(candidates.length, 0);
});

test('cross-sell: a complementary product not resolved in DecisionInput is excluded', () => {
  const unresolvedId = new Types.ObjectId();
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [unresolvedId] });
  const input = buildDecisionInput([requestOf(main)], [main]); // unresolvedId is not in `products`

  const candidates = findCandidates(generateCommercialCandidates(input), 'CROSS_SELL');

  assert.strictEqual(candidates.length, 0);
});

test('cross-sell: a product is never cross-sold against itself', () => {
  const main = buildProduct({ name: 'Headphones' });
  main.complementaryProducts = [main.productId];
  const input = buildDecisionInput([requestOf(main)], [main]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'CROSS_SELL');

  assert.strictEqual(candidates.length, 0);
});

test('cross-sell: a duplicate relationship entry is deduplicated to a single candidate', () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({
    name: 'Headphones',
    complementaryProducts: [accessory.productId, accessory.productId],
  });
  const input = buildDecisionInput([requestOf(main)], [main, accessory]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'CROSS_SELL');

  assert.strictEqual(candidates.length, 1);
});

test('cross-sell: insufficient inventory on the complementary product excludes the candidate', () => {
  const accessory = buildProduct({ name: 'Case', inventory: { quantity: 0, trackInventory: true } });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([requestOf(main)], [main, accessory]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'CROSS_SELL');

  assert.strictEqual(candidates.length, 0);
});

test('cross-sell: low stock alone (below lowStockThreshold, but still available) does not exclude the candidate', () => {
  const accessory = buildProduct({
    name: 'Case',
    inventory: { quantity: 2, trackInventory: true, lowStockThreshold: 10 },
  });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([requestOf(main)], [main, accessory]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'CROSS_SELL');

  assert.strictEqual(candidates.length, 1);
});

test('cross-sell: untracked inventory never blocks the candidate regardless of quantity', () => {
  const accessory = buildProduct({ name: 'Case', inventory: { quantity: 0, trackInventory: false } });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([requestOf(main)], [main, accessory]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'CROSS_SELL');

  assert.strictEqual(candidates.length, 1);
});

// --- Substitute -----------------------------------------------------------------

test('substitute: a valid substitute produces a SUBSTITUTE candidate mirroring the requested quantity', () => {
  const alt = buildProduct({ name: 'Mid-Range Headphones' });
  const main = buildProduct({ name: 'Premium Headphones', substituteProducts: [alt.productId] });
  const input = buildDecisionInput([requestOf(main, 2)], [main, alt]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'SUBSTITUTE');

  assert.strictEqual(candidates.length, 1);
  assert.deepStrictEqual(candidates[0].lineItems, [{ productId: alt.productId, quantity: 2 }]);
  assert.strictEqual(candidates[0].relationship, 'SUBSTITUTE');
});

test('substitute: an inactive substitute is excluded', () => {
  const alt = buildProduct({ name: 'Mid-Range Headphones', isActive: false });
  const main = buildProduct({ name: 'Premium Headphones', substituteProducts: [alt.productId] });
  const input = buildDecisionInput([requestOf(main)], [main, alt]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'SUBSTITUTE');

  assert.strictEqual(candidates.length, 0);
});

test('substitute: a product is never substituted with itself', () => {
  const main = buildProduct({ name: 'Premium Headphones' });
  main.substituteProducts = [main.productId];
  const input = buildDecisionInput([requestOf(main)], [main]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'SUBSTITUTE');

  assert.strictEqual(candidates.length, 0);
});

test('substitute: insufficient inventory at the mirrored quantity excludes the candidate', () => {
  const alt = buildProduct({ name: 'Mid-Range Headphones', inventory: { quantity: 1, trackInventory: true } });
  const main = buildProduct({ name: 'Premium Headphones', substituteProducts: [alt.productId] });
  const input = buildDecisionInput([requestOf(main, 3)], [main, alt]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'SUBSTITUTE');

  assert.strictEqual(candidates.length, 0);
});

test('substitute: duplicate relationship entries are deduplicated', () => {
  const alt = buildProduct({ name: 'Mid-Range Headphones' });
  const main = buildProduct({
    name: 'Premium Headphones',
    substituteProducts: [alt.productId, alt.productId],
  });
  const input = buildDecisionInput([requestOf(main)], [main, alt]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'SUBSTITUTE');

  assert.strictEqual(candidates.length, 1);
});

// --- Bundle -----------------------------------------------------------------------

test('bundle: a relationship-based bundle is generated from the requested product and its complements', () => {
  const stand = buildProduct({ name: 'Stand' });
  const mouse = buildProduct({ name: 'Mouse' });
  const laptop = buildProduct({ name: 'Laptop', complementaryProducts: [stand.productId, mouse.productId] });
  const input = buildDecisionInput([requestOf(laptop)], [laptop, stand, mouse], { maxBundleSize: 3 });

  const candidates = findCandidates(generateCommercialCandidates(input), 'BUNDLE');

  assert.strictEqual(candidates.length, 1);
  assert.deepStrictEqual(candidates[0].lineItems, [
    { productId: laptop.productId, quantity: 1 },
    { productId: stand.productId, quantity: 1 },
    { productId: mouse.productId, quantity: 1 },
  ]);
});

test('bundle: never exceeds maxBundleSize even when more complementary products exist', () => {
  const a = buildProduct({ name: 'A' });
  const b = buildProduct({ name: 'B' });
  const c = buildProduct({ name: 'C' });
  const main = buildProduct({ name: 'Main', complementaryProducts: [a.productId, b.productId, c.productId] });
  const input = buildDecisionInput([requestOf(main)], [main, a, b, c], { maxBundleSize: 2 });

  const candidates = findCandidates(generateCommercialCandidates(input), 'BUNDLE');

  assert.strictEqual(candidates.length, 1);
  assert.strictEqual(candidates[0].lineItems.length, 2); // main + exactly 1 partner, capped by maxBundleSize
});

test('bundle: maxBundleSize below 2 never produces a bundle', () => {
  const accessory = buildProduct({ name: 'Accessory' });
  const main = buildProduct({ name: 'Main', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([requestOf(main)], [main, accessory], { maxBundleSize: 1 });

  const candidates = findCandidates(generateCommercialCandidates(input), 'BUNDLE');

  assert.strictEqual(candidates.length, 0);
});

test('bundle: duplicate products are never repeated within the same bundle', () => {
  const accessory = buildProduct({ name: 'Accessory' });
  const main = buildProduct({
    name: 'Main',
    complementaryProducts: [accessory.productId, accessory.productId],
  });
  const input = buildDecisionInput([requestOf(main)], [main, accessory], { maxBundleSize: 3 });

  const candidates = findCandidates(generateCommercialCandidates(input), 'BUNDLE');

  assert.strictEqual(candidates.length, 1);
  assert.strictEqual(candidates[0].lineItems.length, 2); // main + accessory, not repeated
});

test('bundle: an inactive complementary product is excluded from the bundle', () => {
  const inactive = buildProduct({ name: 'Discontinued', isActive: false });
  const active = buildProduct({ name: 'Active Accessory' });
  const main = buildProduct({ name: 'Main', complementaryProducts: [inactive.productId, active.productId] });
  const input = buildDecisionInput([requestOf(main)], [main, inactive, active], { maxBundleSize: 3 });

  const candidates = findCandidates(generateCommercialCandidates(input), 'BUNDLE');

  assert.strictEqual(candidates.length, 1);
  assert.deepStrictEqual(
    candidates[0].lineItems.map((li) => li.productId.toString()),
    [main.productId.toString(), active.productId.toString()],
  );
});

test('bundle: insufficient inventory on a complementary product excludes it, but the bundle still forms with the rest', () => {
  const outOfStock = buildProduct({ name: 'Out of Stock', inventory: { quantity: 0, trackInventory: true } });
  const inStock = buildProduct({ name: 'In Stock' });
  const main = buildProduct({ name: 'Main', complementaryProducts: [outOfStock.productId, inStock.productId] });
  const input = buildDecisionInput([requestOf(main)], [main, outOfStock, inStock], { maxBundleSize: 3 });

  const candidates = findCandidates(generateCommercialCandidates(input), 'BUNDLE');

  assert.strictEqual(candidates.length, 1);
  assert.strictEqual(candidates[0].lineItems.length, 2); // main + inStock only
});

test('bundle: no bundle is generated when there are no valid complementary products', () => {
  const main = buildProduct({ name: 'Main', complementaryProducts: [] });
  const input = buildDecisionInput([requestOf(main)], [main], { maxBundleSize: 3 });

  const candidates = findCandidates(generateCommercialCandidates(input), 'BUNDLE');

  assert.strictEqual(candidates.length, 0);
});

// --- Strategies -------------------------------------------------------------------

test('DIRECT: represents the requested product(s) unmodified when fulfillable', () => {
  const a = buildProduct({ name: 'A' });
  const b = buildProduct({ name: 'B' });
  const input = buildDecisionInput([requestOf(a, 2), requestOf(b, 1)], [a, b]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'DIRECT');

  assert.strictEqual(candidates.length, 1);
  assert.deepStrictEqual(candidates[0].lineItems, [
    { productId: a.productId, quantity: 2 },
    { productId: b.productId, quantity: 1 },
  ]);
  assert.deepStrictEqual(candidates[0].candidateProductIds, []);
});

test('DIRECT: not generated when a requested item cannot be fulfilled as-is (inactive)', () => {
  const a = buildProduct({ name: 'A', isActive: false });
  const input = buildDecisionInput([requestOf(a)], [a]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'DIRECT');

  assert.strictEqual(candidates.length, 0);
});

test('DIRECT: not generated when requested quantity exceeds tracked inventory', () => {
  const a = buildProduct({ name: 'A', inventory: { quantity: 1, trackInventory: true } });
  const input = buildDecisionInput([requestOf(a, 5)], [a]);

  const candidates = findCandidates(generateCommercialCandidates(input), 'DIRECT');

  assert.strictEqual(candidates.length, 0);
});

test('DISCOUNT: represents the requested product(s) with an informational ceiling, never a recommended value', () => {
  const a = buildProduct({ name: 'A' });
  const input = buildDecisionInput([requestOf(a)], [a], { maxDiscountPercentage: 7.5 });

  const candidates = findCandidates(generateCommercialCandidates(input), 'DISCOUNT');

  assert.strictEqual(candidates.length, 1);
  assert.strictEqual(candidates[0].discountCeilingPercentage, 7.5);
  assert.deepStrictEqual(candidates[0].lineItems, [{ productId: a.productId, quantity: 1 }]);
});

test('DISCOUNT: not generated when the merchant policy allows no discount at all', () => {
  const a = buildProduct({ name: 'A' });
  const input = buildDecisionInput([requestOf(a)], [a], { maxDiscountPercentage: 0 });

  const candidates = findCandidates(generateCommercialCandidates(input), 'DISCOUNT');

  assert.strictEqual(candidates.length, 0);
});

test('NONE: never generated, even when explicitly allowed by policy', () => {
  const a = buildProduct({ name: 'A' });
  const input = buildDecisionInput([requestOf(a)], [a], { allowedStrategies: ['DIRECT', 'NONE'] });

  const candidates = findCandidates(generateCommercialCandidates(input), 'NONE');

  assert.strictEqual(candidates.length, 0);
});

// --- Determinism -------------------------------------------------------------------

test('determinism: identical input produces identical candidates in identical order', () => {
  const stand = buildProduct({ name: 'Stand' });
  const mouse = buildProduct({ name: 'Mouse' });
  const substitute = buildProduct({ name: 'Substitute Laptop' });
  const laptop = buildProduct({
    name: 'Laptop',
    complementaryProducts: [stand.productId, mouse.productId],
    substituteProducts: [substitute.productId],
  });
  const input = buildDecisionInput([requestOf(laptop)], [laptop, stand, mouse, substitute]);

  const first = generateCommercialCandidates(input);
  const second = generateCommercialCandidates(input);

  assert.deepStrictEqual(first, second);
});

test('determinism: candidates are ordered by STRATEGIES enum order, then requestedItems order, then relationship array order', () => {
  const stand = buildProduct({ name: 'Stand' });
  const mouse = buildProduct({ name: 'Mouse' });
  const substitute = buildProduct({ name: 'Substitute' });
  const main = buildProduct({
    name: 'Main',
    complementaryProducts: [stand.productId, mouse.productId],
    substituteProducts: [substitute.productId],
  });
  const input = buildDecisionInput([requestOf(main)], [main, stand, mouse, substitute], { maxBundleSize: 3 });

  const candidates = generateCommercialCandidates(input);
  const strategyOrder = candidates.map((c) => c.strategy);

  assert.deepStrictEqual(strategyOrder, ['DIRECT', 'CROSS_SELL', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT']);
  const crossSellPartners = candidates
    .filter((c) => c.strategy === 'CROSS_SELL')
    .map((c) => c.candidateProductIds[0].toString());
  assert.deepStrictEqual(crossSellPartners, [stand.productId.toString(), mouse.productId.toString()]);
});

// --- Boundedness -------------------------------------------------------------------

test('boundedness: a large catalog with no relationships to the requested product yields no cross-sell/substitute/bundle candidates', () => {
  const requested = buildProduct({ name: 'Requested' });
  const unrelatedCatalog = Array.from({ length: 200 }, (_, i) => buildProduct({ name: `Unrelated ${i}` }));
  const input = buildDecisionInput([requestOf(requested)], [requested, ...unrelatedCatalog]);

  const candidates = generateCommercialCandidates(input);

  assert.strictEqual(findCandidates(candidates, 'CROSS_SELL').length, 0);
  assert.strictEqual(findCandidates(candidates, 'SUBSTITUTE').length, 0);
  assert.strictEqual(findCandidates(candidates, 'BUNDLE').length, 0);
  // Only DIRECT (and DISCOUNT, since the default policy allows a discount) survive.
  assert.strictEqual(candidates.length, 2);
});

test('boundedness: candidate count scales with declared relationships, not with catalog size', () => {
  const complements = [buildProduct({ name: 'C1' }), buildProduct({ name: 'C2' })];
  const requested = buildProduct({ name: 'Requested', complementaryProducts: complements.map((c) => c.productId) });
  const noise = Array.from({ length: 500 }, (_, i) => buildProduct({ name: `Noise ${i}` }));
  const input = buildDecisionInput([requestOf(requested)], [requested, ...complements, ...noise], {
    maxBundleSize: 3,
  });

  const candidates = generateCommercialCandidates(input);

  // DIRECT(1) + CROSS_SELL(2) + BUNDLE(1) + DISCOUNT(1) — never proportional to the 500-product noise.
  assert.strictEqual(candidates.length, 5);
});

// --- Separation of responsibility ---------------------------------------------------

test('separation of responsibility: candidates never carry price, cost, or margin fields', () => {
  const accessory = buildProduct({ name: 'Accessory', price: 12345, cost: 6789 });
  const main = buildProduct({ name: 'Main', price: 99999, cost: 55555, complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([requestOf(main)], [main, accessory]);

  const candidates = generateCommercialCandidates(input);

  for (const candidate of candidates) {
    assert.strictEqual(Object.prototype.hasOwnProperty.call(candidate, 'price'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(candidate, 'cost'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(candidate, 'originalAmount'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(candidate, 'finalAmount'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(candidate, 'expectedMarginAmount'), false);
    for (const lineItem of candidate.lineItems) {
      assert.deepStrictEqual(Object.keys(lineItem).sort(), ['productId', 'quantity']);
    }
  }
});

test('separation of responsibility: a DISCOUNT candidate never proposes a specific percentage beyond the policy ceiling itself', () => {
  const a = buildProduct({ name: 'A' });
  const input = buildDecisionInput([requestOf(a)], [a], { maxDiscountPercentage: 5 });

  const [discountCandidate] = findCandidates(generateCommercialCandidates(input), 'DISCOUNT');

  assert.strictEqual(discountCandidate.discountCeilingPercentage, 5);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(discountCandidate, 'proposedDiscountPercentage'), false);
});

test('separation of responsibility: the generator is a pure function of its input (no I/O, no mutation of the input)', () => {
  const accessory = buildProduct({ name: 'Accessory' });
  const main = buildProduct({ name: 'Main', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([requestOf(main)], [main, accessory]);
  const snapshot = JSON.parse(JSON.stringify(input));

  generateCommercialCandidates(input);

  assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), snapshot);
});

// --- Seed data sanity check ---------------------------------------------------------
// Builds a DecisionInput generically from src/seed/seed-data.ts (no hardcoded
// ObjectIds or seed-specific branches in the generator itself) to prove the
// relationship-driven implementation naturally rediscovers the scenarios we
// intentionally seeded.

function buildDecisionInputFromSeed(
  requestedSkus: string[],
  policyOverrides: Partial<DecisionPolicy> = {},
): { input: DecisionInput; idBySku: Map<string, Types.ObjectId> } {
  const idBySku = new Map<string, Types.ObjectId>(PRODUCT_SEEDS.map((p) => [p.sku, new Types.ObjectId()]));

  const products: DecisionProduct[] = PRODUCT_SEEDS.map((p) => ({
    productId: idBySku.get(p.sku)!,
    name: p.name,
    category: p.category,
    attributes: p.attributes,
    price: p.price,
    cost: p.cost,
    isActive: p.isActive,
    inventory: {
      quantity: p.inventory.quantity,
      trackInventory: p.inventory.trackInventory,
      lowStockThreshold: p.inventory.lowStockThreshold,
    },
    complementaryProducts: p.complementarySkus.map((sku) => idBySku.get(sku)!),
    substituteProducts: p.substituteSkus.map((sku) => idBySku.get(sku)!),
  }));

  const requestedItems = requestedSkus.map((sku) => ({ productId: idBySku.get(sku)!, quantity: 1 }));

  const input: DecisionInput = {
    merchantId: new Types.ObjectId(),
    merchant: { businessObjective: 'MAXIMIZE_REVENUE', currency: 'INR' },
    policy: { policyId: new Types.ObjectId(), ...MERCHANT_POLICY_SEED, ...policyOverrides },
    requestedItems,
    products,
  };

  return { input, idBySku };
}

test('seed data: Premium Wireless Headphones cross-sells the carrying case and USB-C adapter', () => {
  const { input, idBySku } = buildDecisionInputFromSeed(['ACM-AUD-001']);

  const crossSell = findCandidates(generateCommercialCandidates(input), 'CROSS_SELL');
  const partnerIds = crossSell.map((c) => c.candidateProductIds[0].toString()).sort();

  assert.deepStrictEqual(
    partnerIds,
    [idBySku.get('ACM-ACC-003')!.toString(), idBySku.get('ACM-ACC-004')!.toString()].sort(),
  );
});

test('seed data: UltraBook Pro Laptop cross-sells the stand and the wireless mouse', () => {
  const { input, idBySku } = buildDecisionInputFromSeed(['ACM-CMP-005']);

  const crossSell = findCandidates(generateCommercialCandidates(input), 'CROSS_SELL');
  const partnerIds = crossSell.map((c) => c.candidateProductIds[0].toString()).sort();

  assert.deepStrictEqual(
    partnerIds,
    [idBySku.get('ACM-ACC-006')!.toString(), idBySku.get('ACM-ACC-007')!.toString()].sort(),
  );

  const bundle = findCandidates(generateCommercialCandidates(input), 'BUNDLE');
  assert.strictEqual(bundle.length, 1);
  assert.strictEqual(bundle[0].lineItems.length, 3); // laptop + stand + mouse, within maxBundleSize: 3
});

test('seed data: Premium Wireless Headphones substitutes to the Mid-Range Wireless Headphones', () => {
  const { input, idBySku } = buildDecisionInputFromSeed(['ACM-AUD-001']);

  const substitutes = findCandidates(generateCommercialCandidates(input), 'SUBSTITUTE');

  assert.strictEqual(substitutes.length, 1);
  assert.strictEqual(substitutes[0].candidateProductIds[0].toString(), idBySku.get('ACM-AUD-002')!.toString());
});

test('seed data: Smart Fitness Watch substitutes to the Fitness Band Lite', () => {
  const { input, idBySku } = buildDecisionInputFromSeed(['ACM-WER-008']);

  const substitutes = findCandidates(generateCommercialCandidates(input), 'SUBSTITUTE');

  assert.strictEqual(substitutes.length, 1);
  assert.strictEqual(substitutes[0].candidateProductIds[0].toString(), idBySku.get('ACM-WER-009')!.toString());
});
