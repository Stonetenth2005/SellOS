import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { parseAgentProposal } from './agent-proposal-parser.service';

function validId(): string {
  return new Types.ObjectId().toString();
}

function validProposalJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    strategy: 'DIRECT',
    lineItems: [{ productId: validId(), quantity: 1 }],
    explanation: 'Customer asked for this product directly.',
    ...overrides,
  });
}

// --- Valid input --------------------------------------------------------

test('parser: a valid structured proposal parses successfully', () => {
  const productId = validId();
  const raw = JSON.stringify({
    strategy: 'CROSS_SELL',
    lineItems: [
      { productId, quantity: 2 },
      { productId: validId(), quantity: 1 },
    ],
    proposedDiscountPercentage: 5,
    agentEstimate: { expectedRevenue: 1000, expectedMarginAmount: 200, expectedMarginPercent: 20 },
    explanation: 'Case pairs well with these headphones.',
  });

  const result = parseAgentProposal(raw);

  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  assert.strictEqual(result.proposal.strategy, 'CROSS_SELL');
  assert.strictEqual(result.proposal.lineItems.length, 2);
  assert.strictEqual(result.proposal.lineItems[0].productId.toString(), productId);
  assert.strictEqual(result.proposal.lineItems[0].quantity, 2);
  assert.strictEqual(result.proposal.proposedDiscountPercentage, 5);
  assert.strictEqual(result.proposal.agentEstimate?.expectedMarginPercent, 20);
  assert.strictEqual(result.proposal.explanation, 'Case pairs well with these headphones.');
});

test('parser: a valid NONE proposal with empty line items parses successfully', () => {
  const raw = JSON.stringify({ strategy: 'NONE', lineItems: [], explanation: 'Nothing fits well here.' });

  const result = parseAgentProposal(raw);

  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  assert.strictEqual(result.proposal.strategy, 'NONE');
  assert.deepStrictEqual(result.proposal.lineItems, []);
});

// --- Malformed: not JSON / not an object -------------------------------

test('parser: non-JSON text is rejected as malformed', () => {
  const result = parseAgentProposal('I recommend a 10% discount on the headphones.');

  assert.strictEqual(result.ok, false);
  if (result.ok) return;
  assert.ok(result.error.length > 0);
});

test('parser: a JSON array (not an object) is rejected as malformed', () => {
  const result = parseAgentProposal('[1, 2, 3]');
  assert.strictEqual(result.ok, false);
});

test('parser: a JSON primitive (not an object) is rejected as malformed', () => {
  const result = parseAgentProposal('"DIRECT"');
  assert.strictEqual(result.ok, false);
});

// --- Malformed: strategy -------------------------------------------------

test('parser: a missing strategy is rejected', () => {
  const raw = JSON.stringify({ lineItems: [{ productId: validId(), quantity: 1 }], explanation: 'x' });
  const result = parseAgentProposal(raw);
  assert.strictEqual(result.ok, false);
});

test('parser: an invalid strategy value is rejected', () => {
  const result = parseAgentProposal(validProposalJson({ strategy: 'GIVE_IT_AWAY_FREE' }));
  assert.strictEqual(result.ok, false);
});

// --- Malformed: line items / quantities -----------------------------------

test('parser: lineItems that is not an array is rejected', () => {
  const result = parseAgentProposal(validProposalJson({ lineItems: 'headphones' }));
  assert.strictEqual(result.ok, false);
});

test('parser: an invalidly-formatted productId is rejected', () => {
  const result = parseAgentProposal(validProposalJson({ lineItems: [{ productId: 'not-a-real-id', quantity: 1 }] }));
  assert.strictEqual(result.ok, false);
});

test('parser: a zero quantity is rejected', () => {
  const result = parseAgentProposal(validProposalJson({ lineItems: [{ productId: validId(), quantity: 0 }] }));
  assert.strictEqual(result.ok, false);
});

test('parser: a negative quantity is rejected', () => {
  const result = parseAgentProposal(validProposalJson({ lineItems: [{ productId: validId(), quantity: -1 }] }));
  assert.strictEqual(result.ok, false);
});

test('parser: a non-integer quantity is rejected', () => {
  const result = parseAgentProposal(validProposalJson({ lineItems: [{ productId: validId(), quantity: 1.5 }] }));
  assert.strictEqual(result.ok, false);
});

test('parser: a non-numeric quantity is rejected', () => {
  const result = parseAgentProposal(validProposalJson({ lineItems: [{ productId: validId(), quantity: 'two' }] }));
  assert.strictEqual(result.ok, false);
});

test('parser: duplicate product ids within line items are rejected', () => {
  const id = validId();
  const result = parseAgentProposal(
    validProposalJson({
      lineItems: [
        { productId: id, quantity: 1 },
        { productId: id, quantity: 2 },
      ],
    }),
  );
  assert.strictEqual(result.ok, false);
});

// --- Malformed: explanation -----------------------------------------------

test('parser: a missing explanation is rejected', () => {
  const raw = JSON.stringify({ strategy: 'DIRECT', lineItems: [{ productId: validId(), quantity: 1 }] });
  const result = parseAgentProposal(raw);
  assert.strictEqual(result.ok, false);
});

test('parser: an empty explanation is rejected', () => {
  const result = parseAgentProposal(validProposalJson({ explanation: '   ' }));
  assert.strictEqual(result.ok, false);
});

// --- Malformed: optional advisory fields -----------------------------------

test('parser: a non-numeric proposedDiscountPercentage is rejected', () => {
  const result = parseAgentProposal(validProposalJson({ proposedDiscountPercentage: '5%' }));
  assert.strictEqual(result.ok, false);
});

test('parser: a non-numeric agentEstimate field is rejected', () => {
  const result = parseAgentProposal(validProposalJson({ agentEstimate: { expectedMarginPercent: 'high' } }));
  assert.strictEqual(result.ok, false);
});

// --- Security: untrusted economic fields are dropped, never trusted -------

test('parser: agent-supplied trusted-looking economic fields are dropped, never carried into the parsed proposal', () => {
  const raw = validProposalJson({
    unitPrice: 1,
    unitCost: 1,
    finalAmount: 999999,
    originalAmount: 999999,
    discountAmount: 0,
    expectedMarginAmount: 999999,
    policyPassed: true,
    isValid: true,
  });

  const result = parseAgentProposal(raw);

  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  const keys = Object.keys(result.proposal);
  for (const untrustedField of [
    'unitPrice',
    'unitCost',
    'finalAmount',
    'originalAmount',
    'discountAmount',
    'policyPassed',
    'isValid',
  ]) {
    assert.ok(!keys.includes(untrustedField), `untrusted field "${untrustedField}" leaked into parsed AgentProposal`);
  }
});

test('parser: does not mutate the raw string it is given', () => {
  const raw = validProposalJson();
  const rawSnapshot = `${raw}`;

  parseAgentProposal(raw);

  assert.strictEqual(raw, rawSnapshot);
});
