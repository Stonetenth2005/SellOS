import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { matchProposalToCandidate, productSetMatches } from './candidate-matcher.service';
import type {
  AgentProposal,
  CommercialCandidate,
  DecisionInput,
  DecisionPolicy,
  DecisionProduct,
} from '../types/decision-contract.types';

function buildPolicy(overrides: Partial<DecisionPolicy> = {}): DecisionPolicy {
  return {
    policyId: new Types.ObjectId(),
    maxDiscountPercentage: 5,
    minMarginPercentage: 20,
    maxBundleSize: 3,
    maxOfferAmount: 5000000,
    maxTransactionValue: 10000000,
    allowedStrategies: ['DIRECT', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT', 'NONE'],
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

function buildProposal(overrides: Partial<AgentProposal> = {}): AgentProposal {
  return {
    strategy: 'DIRECT',
    lineItems: [],
    explanation: 'Test proposal',
    ...overrides,
  };
}

test('candidate matcher: exact strategy + product-set match grounds the proposal', () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([{ productId: main.productId, quantity: 1 }], [main, accessory]);

  const proposal = buildProposal({
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId: main.productId, quantity: 1 },
      { productId: accessory.productId, quantity: 1 },
    ],
  });

  const result = matchProposalToCandidate(input, proposal);

  assert.strictEqual(result.matched, true);
  assert.strictEqual(result.matchedCandidate?.strategy, 'CROSS_SELL');
  assert.deepStrictEqual(result.matchedCandidate?.candidateProductIds, [accessory.productId]);
});

test('candidate matcher: agent-chosen quantities do not affect grounding', () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([{ productId: main.productId, quantity: 1 }], [main, accessory]);

  // Generated candidate quantity for the accessory is 1; agent proposes 3.
  const proposal = buildProposal({
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId: main.productId, quantity: 2 },
      { productId: accessory.productId, quantity: 3 },
    ],
  });

  const result = matchProposalToCandidate(input, proposal);

  assert.strictEqual(result.matched, true);
});

test('candidate matcher: right strategy, wrong product set is UNGROUNDED_PROPOSAL', () => {
  const caseAccessory = buildProduct({ name: 'Case' });
  const adapter = buildProduct({ name: 'Adapter' });
  const laptop = buildProduct({ name: 'Laptop' }); // not a complementary product of headphones
  const main = buildProduct({
    name: 'Headphones',
    complementaryProducts: [caseAccessory.productId, adapter.productId],
  });
  const input = buildDecisionInput(
    [{ productId: main.productId, quantity: 1 }],
    [main, caseAccessory, adapter, laptop],
  );

  const proposal = buildProposal({
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId: main.productId, quantity: 1 },
      { productId: laptop.productId, quantity: 1 }, // hallucinated pairing
    ],
  });

  const result = matchProposalToCandidate(input, proposal);

  assert.strictEqual(result.matched, false);
  assert.strictEqual(result.reason, 'UNGROUNDED_PROPOSAL');
  assert.ok(result.message && result.message.length > 0);
  assert.strictEqual(result.matchedCandidate, undefined);
});

test('candidate matcher: strategy mismatch against an otherwise-real product set is UNGROUNDED_PROPOSAL', () => {
  const product = buildProduct({ name: 'Widget' });
  const input = buildDecisionInput([{ productId: product.productId, quantity: 1 }], [product], {
    maxDiscountPercentage: 0, // suppress DISCOUNT candidate generation
  });

  // Only a DIRECT candidate is generated for this input; proposing DISCOUNT
  // for the same product set must not match it.
  const proposal = buildProposal({
    strategy: 'DISCOUNT',
    lineItems: [{ productId: product.productId, quantity: 1 }],
    proposedDiscountPercentage: 5,
  });

  const result = matchProposalToCandidate(input, proposal);

  assert.strictEqual(result.matched, false);
  assert.strictEqual(result.reason, 'UNGROUNDED_PROPOSAL');
});

test('candidate matcher: hallucinated product id (not in DecisionInput.products at all) is UNGROUNDED_PROPOSAL', () => {
  const product = buildProduct({ name: 'Widget' });
  const input = buildDecisionInput([{ productId: product.productId, quantity: 1 }], [product]);

  const proposal = buildProposal({
    strategy: 'DIRECT',
    lineItems: [{ productId: new Types.ObjectId(), quantity: 1 }], // never resolved anywhere
  });

  const result = matchProposalToCandidate(input, proposal);

  assert.strictEqual(result.matched, false);
  assert.strictEqual(result.reason, 'UNGROUNDED_PROPOSAL');
});

test('candidate matcher: duplicate product ids collapse via set semantics, not multiset', () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([{ productId: main.productId, quantity: 1 }], [main, accessory]);

  // The accessory id is duplicated, but the underlying SET of ids still
  // equals the generated candidate's set — this must still match, proving
  // the rule is "product-ID set", not "product-ID multiset"/array length.
  const proposal = buildProposal({
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId: main.productId, quantity: 1 },
      { productId: accessory.productId, quantity: 1 },
      { productId: accessory.productId, quantity: 2 },
    ],
  });

  const result = matchProposalToCandidate(input, proposal);

  assert.strictEqual(result.matched, true);
});

test('candidate matcher: NONE always matches without requiring any candidate', () => {
  const product = buildProduct({ name: 'Widget', isActive: false }); // unsellable — no candidates at all
  const input = buildDecisionInput([{ productId: product.productId, quantity: 1 }], [product]);

  const proposal = buildProposal({ strategy: 'NONE', lineItems: [] });

  const result = matchProposalToCandidate(input, proposal);

  assert.strictEqual(result.matched, true);
  assert.strictEqual(result.matchedCandidate, undefined);
  assert.strictEqual(result.reason, undefined);
});

test('candidate matcher: matching is not subset/superset — a candidate with more items than proposed is not a match', () => {
  const partner1 = buildProduct({ name: 'Case' });
  const partner2 = buildProduct({ name: 'Adapter' });
  const main = buildProduct({
    name: 'Headphones',
    complementaryProducts: [partner1.productId, partner2.productId],
  });
  const input = buildDecisionInput(
    [{ productId: main.productId, quantity: 1 }],
    [main, partner1, partner2],
    { maxBundleSize: 3 },
  );

  // The generated BUNDLE candidate contains all three products; proposing
  // only two of them must not match it (exact-set only).
  const proposal = buildProposal({
    strategy: 'BUNDLE',
    lineItems: [
      { productId: main.productId, quantity: 1 },
      { productId: partner1.productId, quantity: 1 },
    ],
  });

  const result = matchProposalToCandidate(input, proposal);

  assert.strictEqual(result.matched, false);
  assert.strictEqual(result.reason, 'UNGROUNDED_PROPOSAL');
});

test('candidate matcher: deterministic — identical input/proposal produce identical results', () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([{ productId: main.productId, quantity: 1 }], [main, accessory]);
  const proposal = buildProposal({
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId: main.productId, quantity: 1 },
      { productId: accessory.productId, quantity: 1 },
    ],
  });

  const first = matchProposalToCandidate(input, proposal);
  const second = matchProposalToCandidate(input, proposal);

  assert.deepStrictEqual(first, second);
});

// --- productSetMatches (exported for offer.service.ts's defensive check) ---

function buildCandidate(overrides: Partial<CommercialCandidate> = {}): CommercialCandidate {
  return {
    strategy: 'DIRECT',
    lineItems: [],
    sourceProductIds: [],
    candidateProductIds: [],
    reason: 'Test candidate.',
    ...overrides,
  };
}

test('productSetMatches: same strategy and product set matches', () => {
  const a = new Types.ObjectId();
  const b = new Types.ObjectId();
  const candidate = buildCandidate({
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId: a, quantity: 1 },
      { productId: b, quantity: 1 },
    ],
  });
  const proposal = buildProposal({
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId: a, quantity: 5 }, // quantity differences don't matter
      { productId: b, quantity: 9 },
    ],
  });

  assert.strictEqual(productSetMatches(candidate, proposal), true);
});

test('productSetMatches: different strategy does not match', () => {
  const a = new Types.ObjectId();
  const candidate = buildCandidate({ strategy: 'DIRECT', lineItems: [{ productId: a, quantity: 1 }] });
  const proposal = buildProposal({ strategy: 'DISCOUNT', lineItems: [{ productId: a, quantity: 1 }] });

  assert.strictEqual(productSetMatches(candidate, proposal), false);
});

test('productSetMatches: different product set does not match', () => {
  const a = new Types.ObjectId();
  const b = new Types.ObjectId();
  const candidate = buildCandidate({ strategy: 'DIRECT', lineItems: [{ productId: a, quantity: 1 }] });
  const proposal = buildProposal({ strategy: 'DIRECT', lineItems: [{ productId: b, quantity: 1 }] });

  assert.strictEqual(productSetMatches(candidate, proposal), false);
});

test('candidate matcher: does not mutate DecisionInput or the proposal', () => {
  const accessory = buildProduct({ name: 'Case' });
  const main = buildProduct({ name: 'Headphones', complementaryProducts: [accessory.productId] });
  const input = buildDecisionInput([{ productId: main.productId, quantity: 1 }], [main, accessory]);
  const proposal = buildProposal({
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId: main.productId, quantity: 1 },
      { productId: accessory.productId, quantity: 1 },
    ],
  });

  const inputSnapshot = JSON.parse(JSON.stringify(input));
  const proposalSnapshot = JSON.parse(JSON.stringify(proposal));

  matchProposalToCandidate(input, proposal);

  assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), inputSnapshot);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(proposal)), proposalSnapshot);
});
