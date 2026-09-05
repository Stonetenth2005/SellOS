import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type {
  createOfferFromCandidate as CreateOfferFn,
  createOfferFromProposal as CreateOfferFromProposalFn,
} from './offer.service';
import type {
  OfferValidationError as OfferValidationErrorClass,
  UngroundedOfferAttemptError as UngroundedOfferAttemptErrorClass,
} from './offer.errors';
import type { Offer as OfferModel } from '../models/offer.model';
import type {
  AgentProposal,
  CommercialCandidate,
  DecisionInput,
  DecisionPolicy,
  DecisionProduct,
} from '../types/decision-contract.types';

let createOfferFromCandidate: typeof CreateOfferFn;
let createOfferFromProposal: typeof CreateOfferFromProposalFn;
let OfferValidationError: typeof OfferValidationErrorClass;
let UngroundedOfferAttemptError: typeof UngroundedOfferAttemptErrorClass;
let Offer: typeof OfferModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('offer-service');

  ({ createOfferFromCandidate, createOfferFromProposal } = await import('./offer.service.js'));
  ({ OfferValidationError, UngroundedOfferAttemptError } = await import('./offer.errors.js'));
  ({ Offer } = await import('../models/offer.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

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
    name: 'Premium Wireless Headphones',
    category: 'Audio',
    attributes: {},
    price: 499900,
    cost: 349900,
    isActive: true,
    inventory: { quantity: 40, trackInventory: true, lowStockThreshold: 10 },
    complementaryProducts: [],
    substituteProducts: [],
    ...overrides,
  };
}

function buildDecisionInput(
  products: DecisionProduct[],
  overrides: {
    policy?: Partial<DecisionPolicy>;
    customerId?: Types.ObjectId;
    merchantId?: Types.ObjectId;
  } = {},
): DecisionInput {
  return {
    merchantId: overrides.merchantId ?? new Types.ObjectId(),
    merchant: { businessObjective: 'BALANCED', currency: 'INR' },
    policy: buildPolicy(overrides.policy),
    customer: overrides.customerId ? { customerId: overrides.customerId, isRepeatCustomer: false } : undefined,
    requestedItems: products.map((p) => ({ productId: p.productId, quantity: 1 })),
    products,
  };
}

function directCandidate(product: DecisionProduct, quantity = 1): CommercialCandidate {
  return {
    strategy: 'DIRECT',
    lineItems: [{ productId: product.productId, quantity }],
    sourceProductIds: [product.productId],
    candidateProductIds: [],
    reason: 'Purchase the requested product as-is.',
  };
}

function buildProposal(overrides: Partial<AgentProposal> = {}): AgentProposal {
  return {
    strategy: 'DIRECT',
    lineItems: [],
    explanation: 'Agent proposal.',
    ...overrides,
  };
}

// --- Core happy/unhappy path -------------------------------------------------

test('a valid candidate creates a persisted Offer', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const candidate = directCandidate(product);

  const offer = await createOfferFromCandidate(input, candidate);

  assert.ok(offer._id);
  const stored = await Offer.findById(offer._id);
  assert.ok(stored);
  assert.strictEqual(stored?.strategy, 'DIRECT');
});

test('an invalid candidate (disallowed strategy) creates no Offer', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product], { policy: { allowedStrategies: ['DIRECT'] } });
  const candidate: CommercialCandidate = {
    strategy: 'SUBSTITUTE',
    lineItems: [{ productId: product.productId, quantity: 1 }],
    sourceProductIds: [product.productId],
    candidateProductIds: [],
    reason: 'Not actually allowed.',
  };

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  await assert.rejects(() => createOfferFromCandidate(input, candidate), OfferValidationError);
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(countAfter, countBefore);
});

test('a policy violation (discount above the merchant maximum) creates no Offer', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product], { policy: { maxDiscountPercentage: 5 } });
  const candidate: CommercialCandidate = {
    strategy: 'DISCOUNT',
    lineItems: [{ productId: product.productId, quantity: 1 }],
    sourceProductIds: [product.productId],
    candidateProductIds: [],
    reason: 'Discount candidate.',
    discountCeilingPercentage: 50, // exceeds the policy maximum
  };

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });

  try {
    await createOfferFromCandidate(input, candidate);
    assert.fail('expected createOfferFromCandidate to reject');
  } catch (err) {
    assert.ok(err instanceof OfferValidationError);
    assert.ok(err.validation.violations.some((v) => v.rule === 'MAX_DISCOUNT_PERCENTAGE'));
  }

  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });
  assert.strictEqual(countAfter, countBefore);
});

// --- Frozen snapshot ----------------------------------------------------------

test('Offer.lineItems contain frozen name/unitPrice/unitCost snapshots from the live Product data', async () => {
  const product = buildProduct({ name: 'Premium Wireless Headphones', price: 499900, cost: 349900 });
  const input = buildDecisionInput([product]);
  const candidate = directCandidate(product, 2);

  const offer = await createOfferFromCandidate(input, candidate);

  assert.strictEqual(offer.lineItems.length, 1);
  assert.strictEqual(offer.lineItems[0].productId.toString(), product.productId.toString());
  assert.strictEqual(offer.lineItems[0].name, 'Premium Wireless Headphones');
  assert.strictEqual(offer.lineItems[0].quantity, 2);
  assert.strictEqual(offer.lineItems[0].unitPrice, 499900);
  assert.strictEqual(offer.lineItems[0].unitCost, 349900);
});

test('changing the Product after Offer creation does not change the already-persisted Offer', async () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product]);
  const candidate = directCandidate(product);

  const offer = await createOfferFromCandidate(input, candidate);
  const originalAmount = offer.originalAmount;
  const unitPrice = offer.lineItems[0].unitPrice;

  // Simulate the Product's price changing later, and even create a second,
  // unrelated Offer against the new price — the first Offer must not move.
  const changedProduct = buildProduct({ productId: product.productId, price: 999999, cost: 1 });
  const laterInput = buildDecisionInput([changedProduct]);
  await createOfferFromCandidate(laterInput, directCandidate(changedProduct));

  const stored = await Offer.findById(offer._id);
  assert.strictEqual(stored?.originalAmount, originalAmount);
  assert.strictEqual(stored?.lineItems[0].unitPrice, unitPrice);
});

// --- Trust boundary -------------------------------------------------------------

test('agent/candidate economic hints are ignored — a tampered candidate cannot inject its own amounts', async () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product]);
  const tamperedCandidate = {
    ...directCandidate(product),
    // CommercialCandidate has no such fields — simulate a caller that
    // (mistakenly or maliciously) attaches them anyway.
    originalAmount: 1,
    finalAmount: 1,
    expectedMarginAmount: 999999999,
  } as unknown as CommercialCandidate;

  const offer = await createOfferFromCandidate(input, tamperedCandidate);

  assert.strictEqual(offer.originalAmount, 100000);
  assert.strictEqual(offer.finalAmount, 100000);
  assert.strictEqual(offer.expectedMarginAmount, 50000);
});

test('calculated amounts come from live Product data, not from the candidate', async () => {
  const a = buildProduct({ price: 100000, cost: 40000 });
  const b = buildProduct({ price: 25000, cost: 10000 });
  const input = buildDecisionInput([a, b]);
  const candidate: CommercialCandidate = {
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId: a.productId, quantity: 1 },
      { productId: b.productId, quantity: 1 },
    ],
    sourceProductIds: [a.productId],
    candidateProductIds: [b.productId],
    relationship: 'COMPLEMENTARY',
    reason: 'Cross-sell.',
  };

  const offer = await createOfferFromCandidate(input, candidate);

  assert.strictEqual(offer.originalAmount, 125000);
  assert.strictEqual(offer.finalAmount, 125000);
  assert.strictEqual(offer.expectedMarginAmount, 75000);
});

// --- DISCOUNT temporary rule ------------------------------------------------------

test('DISCOUNT uses the temporary agreed rule: discountCeilingPercentage becomes the applied discount', async () => {
  const product = buildProduct({ price: 1000000, cost: 700000 });
  const input = buildDecisionInput([product], { policy: { maxDiscountPercentage: 5, minMarginPercentage: 20 } });
  const candidate: CommercialCandidate = {
    strategy: 'DISCOUNT',
    lineItems: [{ productId: product.productId, quantity: 1 }],
    sourceProductIds: [product.productId],
    candidateProductIds: [],
    reason: 'Discount candidate.',
    discountCeilingPercentage: 5,
  };

  const offer = await createOfferFromCandidate(input, candidate);

  assert.strictEqual(offer.discountAmount, 50000); // 5% of 1,000,000
  assert.strictEqual(offer.finalAmount, 950000);
});

test('non-DISCOUNT candidates always have zero discount', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const candidate = directCandidate(product);

  const offer = await createOfferFromCandidate(input, candidate);

  assert.strictEqual(offer.discountAmount, 0);
  assert.strictEqual(offer.finalAmount, offer.originalAmount);
});

// --- Monetary precision -----------------------------------------------------------

test('all persisted monetary values are integer minor units', async () => {
  const product = buildProduct({ price: 333333, cost: 111111 });
  const input = buildDecisionInput([product], { policy: { maxDiscountPercentage: 100, minMarginPercentage: -1000 } });
  const candidate: CommercialCandidate = {
    strategy: 'DISCOUNT',
    lineItems: [{ productId: product.productId, quantity: 3 }],
    sourceProductIds: [product.productId],
    candidateProductIds: [],
    reason: 'Discount candidate.',
    discountCeilingPercentage: 100 / 3,
  };

  const offer = await createOfferFromCandidate(input, candidate);
  const stored = await Offer.findById(offer._id);

  assert.ok(stored);
  for (const value of [
    stored!.originalAmount,
    stored!.discountAmount,
    stored!.finalAmount,
    stored!.expectedMarginAmount,
  ]) {
    assert.ok(Number.isInteger(value), `expected integer minor units, got ${value}`);
  }
  for (const lineItem of stored!.lineItems) {
    assert.ok(Number.isInteger(lineItem.unitPrice));
    assert.ok(Number.isInteger(lineItem.unitCost));
  }
});

// --- Identity fields --------------------------------------------------------------

test('customerId is persisted when supplied', async () => {
  const product = buildProduct();
  const customerId = new Types.ObjectId();
  const input = buildDecisionInput([product], { customerId });
  const candidate = directCandidate(product);

  const offer = await createOfferFromCandidate(input, candidate);

  assert.strictEqual(offer.customerId?.toString(), customerId.toString());
});

test('customerId is left unset when no customer is supplied', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const candidate = directCandidate(product);

  const offer = await createOfferFromCandidate(input, candidate);

  assert.strictEqual(offer.customerId, undefined);
});

test('policyId is persisted correctly', async () => {
  const product = buildProduct();
  const policyId = new Types.ObjectId();
  const input = buildDecisionInput([product], { policy: { policyId } });
  const candidate = directCandidate(product);

  const offer = await createOfferFromCandidate(input, candidate);

  assert.strictEqual(offer.policyId.toString(), policyId.toString());
});

test('policyValidation is persisted correctly for a passing candidate', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const candidate = directCandidate(product);

  const offer = await createOfferFromCandidate(input, candidate);

  assert.strictEqual(offer.policyValidation?.passed, true);
  assert.deepStrictEqual(offer.policyValidation?.violations, []);
  assert.ok(offer.policyValidation?.checkedAt instanceof Date);
  assert.strictEqual(offer.status, 'VALIDATED');
});

// --- No mutation --------------------------------------------------------------------

test('the input DecisionInput and CommercialCandidate are never mutated', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product], { customerId: new Types.ObjectId() });
  const candidate = directCandidate(product);
  const inputSnapshot = JSON.parse(JSON.stringify(input));
  const candidateSnapshot = JSON.parse(JSON.stringify(candidate));

  await createOfferFromCandidate(input, candidate);

  assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), inputSnapshot);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(candidate)), candidateSnapshot);
});

// --- Independence -------------------------------------------------------------------

test('multiple candidates independently create their own Offers', async () => {
  const a = buildProduct({ name: 'A', price: 100000, cost: 50000 });
  const b = buildProduct({ name: 'B', price: 200000, cost: 80000 });
  const inputA = buildDecisionInput([a]);
  const inputB = buildDecisionInput([b]);

  const offerA = await createOfferFromCandidate(inputA, directCandidate(a));
  const offerB = await createOfferFromCandidate(inputB, directCandidate(b));

  assert.notStrictEqual(offerA._id.toString(), offerB._id.toString());
  assert.strictEqual(offerA.originalAmount, 100000);
  assert.strictEqual(offerB.originalAmount, 200000);

  const storedA = await Offer.findById(offerA._id);
  const storedB = await Offer.findById(offerB._id);
  assert.strictEqual(storedA?.lineItems[0].name, 'A');
  assert.strictEqual(storedB?.lineItems[0].name, 'B');
});

// --- createOfferFromProposal (agent-driven, Stage B) -------------------------------

test('createOfferFromProposal: a grounded proposal creates an Offer using the agent\'s own quantities and explanation', async () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product]);
  const candidate = directCandidate(product, 1); // candidate default quantity is 1
  const proposal = buildProposal({
    strategy: 'DIRECT',
    lineItems: [{ productId: product.productId, quantity: 3 }], // agent chose 3, not the candidate's 1
    explanation: "Agent's own rationale, not the candidate's reason.",
  });

  const offer = await createOfferFromProposal(input, proposal, candidate);

  assert.strictEqual(offer.lineItems[0].quantity, 3);
  assert.strictEqual(offer.originalAmount, 300000);
  assert.strictEqual(offer.explanation, "Agent's own rationale, not the candidate's reason.");
});

test('createOfferFromProposal: no matchedCandidate for a non-NONE strategy is refused before validation, no Offer', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const proposal = buildProposal({
    strategy: 'DIRECT',
    lineItems: [{ productId: product.productId, quantity: 1 }],
  });

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  await assert.rejects(() => createOfferFromProposal(input, proposal, undefined), UngroundedOfferAttemptError);
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(countAfter, countBefore);
});

test('createOfferFromProposal: a matchedCandidate that does not actually ground the proposal is refused, no Offer', async () => {
  const requested = buildProduct({ name: 'Requested' });
  const unrelated = buildProduct({ name: 'Unrelated' });
  const input = buildDecisionInput([requested, unrelated]);
  const mismatchedCandidate = directCandidate(unrelated); // grounds a different product entirely
  const proposal = buildProposal({
    strategy: 'DIRECT',
    lineItems: [{ productId: requested.productId, quantity: 1 }],
  });

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  await assert.rejects(
    () => createOfferFromProposal(input, proposal, mismatchedCandidate),
    UngroundedOfferAttemptError,
  );
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(countAfter, countBefore);
});

test('createOfferFromProposal: strategy NONE is always refused, regardless of any supplied candidate, no Offer', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const proposal = buildProposal({ strategy: 'NONE', lineItems: [] });

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  await assert.rejects(() => createOfferFromProposal(input, proposal, undefined), UngroundedOfferAttemptError);
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(countAfter, countBefore);
});

test('createOfferFromProposal: a grounded proposal that still fails validation (excessive discount) creates no Offer', async () => {
  const product = buildProduct({ price: 1000000, cost: 700000 });
  const input = buildDecisionInput([product], { policy: { maxDiscountPercentage: 5 } });
  const candidate = directCandidate(product);
  const proposal = buildProposal({
    strategy: 'DIRECT',
    lineItems: [{ productId: product.productId, quantity: 1 }],
    proposedDiscountPercentage: 50, // exceeds the policy maximum
  });

  const countBefore = await Offer.countDocuments({ merchantId: input.merchantId });
  await assert.rejects(() => createOfferFromProposal(input, proposal, candidate), OfferValidationError);
  const countAfter = await Offer.countDocuments({ merchantId: input.merchantId });

  assert.strictEqual(countAfter, countBefore);
});

test('createOfferFromProposal: agentEstimate and proposedDiscountPercentage never override backend-calculated economics', async () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product]);
  const candidate = directCandidate(product);
  const proposal = buildProposal({
    strategy: 'DIRECT',
    lineItems: [{ productId: product.productId, quantity: 1 }],
    proposedDiscountPercentage: 0,
    agentEstimate: { expectedRevenue: 1, expectedMarginAmount: 999999999, expectedMarginPercent: 99 },
  });

  const offer = await createOfferFromProposal(input, proposal, candidate);

  assert.strictEqual(offer.originalAmount, 100000);
  assert.strictEqual(offer.finalAmount, 100000);
  assert.strictEqual(offer.expectedMarginAmount, 50000); // backend-computed, not the agent's 999999999
});

test('createOfferFromProposal: a valid DISCOUNT proposal within policy limits is validated and persisted with backend-computed economics', async () => {
  const product = buildProduct({ price: 1000000, cost: 700000 });
  const input = buildDecisionInput([product], { policy: { maxDiscountPercentage: 5, minMarginPercentage: 20 } });
  const candidate: CommercialCandidate = {
    strategy: 'DISCOUNT',
    lineItems: [{ productId: product.productId, quantity: 1 }],
    sourceProductIds: [product.productId],
    candidateProductIds: [],
    reason: 'Discount candidate.',
    discountCeilingPercentage: 5,
  };
  const proposal = buildProposal({
    strategy: 'DISCOUNT',
    lineItems: [{ productId: product.productId, quantity: 1 }],
    proposedDiscountPercentage: 5,
  });

  const offer = await createOfferFromProposal(input, proposal, candidate);

  assert.strictEqual(offer.discountAmount, 50000); // 5% of 1,000,000
  assert.strictEqual(offer.finalAmount, 950000);
});

test('createOfferFromProposal: does not mutate DecisionInput, the proposal, or the matchedCandidate', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const candidate = directCandidate(product);
  const proposal = buildProposal({
    strategy: 'DIRECT',
    lineItems: [{ productId: product.productId, quantity: 1 }],
  });
  const inputSnapshot = JSON.parse(JSON.stringify(input));
  const proposalSnapshot = JSON.parse(JSON.stringify(proposal));
  const candidateSnapshot = JSON.parse(JSON.stringify(candidate));

  await createOfferFromProposal(input, proposal, candidate);

  assert.deepStrictEqual(JSON.parse(JSON.stringify(input)), inputSnapshot);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(proposal)), proposalSnapshot);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(candidate)), candidateSnapshot);
});
