import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { parseNegotiationTurn } from './negotiation-turn-parser.service';

function validId(): string {
  return new Types.ObjectId().toString();
}

function validProposeJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    action: 'PROPOSE',
    message: 'Here is my offer.',
    proposal: {
      strategy: 'DIRECT',
      lineItems: [{ productId: validId(), quantity: 1 }],
      explanation: 'Direct purchase.',
    },
    ...overrides,
  });
}

// --- Valid input --------------------------------------------------------

test('a valid PROPOSE turn parses successfully, with the given actor attached', () => {
  const result = parseNegotiationTurn(validProposeJson(), 'MERCHANT');

  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  assert.strictEqual(result.turn.actor, 'MERCHANT');
  assert.strictEqual(result.turn.action, 'PROPOSE');
  assert.strictEqual(result.turn.message, 'Here is my offer.');
  assert.strictEqual(result.turn.proposal?.strategy, 'DIRECT');
});

test('a valid ACCEPT turn parses successfully with no proposal', () => {
  const raw = JSON.stringify({ action: 'ACCEPT', message: 'Deal.' });
  const result = parseNegotiationTurn(raw, 'BUYER');

  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  assert.strictEqual(result.turn.actor, 'BUYER');
  assert.strictEqual(result.turn.action, 'ACCEPT');
  assert.strictEqual(result.turn.proposal, undefined);
});

test('a valid WALK_AWAY turn parses successfully with no proposal', () => {
  const raw = JSON.stringify({ action: 'WALK_AWAY', message: 'No deal.' });
  const result = parseNegotiationTurn(raw, 'BUYER');

  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  assert.strictEqual(result.turn.action, 'WALK_AWAY');
});

// --- Malformed: envelope ------------------------------------------------

test('non-JSON text is rejected', () => {
  assert.strictEqual(parseNegotiationTurn('I propose a discount.', 'MERCHANT').ok, false);
});

test('a JSON array is rejected', () => {
  assert.strictEqual(parseNegotiationTurn('[1,2,3]', 'MERCHANT').ok, false);
});

test('an invalid action value is rejected', () => {
  const raw = JSON.stringify({ action: 'MAYBE', message: 'x' });
  assert.strictEqual(parseNegotiationTurn(raw, 'MERCHANT').ok, false);
});

test('a missing message is rejected', () => {
  const raw = JSON.stringify({ action: 'ACCEPT' });
  assert.strictEqual(parseNegotiationTurn(raw, 'MERCHANT').ok, false);
});

test('an empty message is rejected', () => {
  const raw = JSON.stringify({ action: 'ACCEPT', message: '   ' });
  assert.strictEqual(parseNegotiationTurn(raw, 'MERCHANT').ok, false);
});

// --- Malformed: proposal presence rules ----------------------------------

test('PROPOSE without a proposal is rejected', () => {
  const raw = JSON.stringify({ action: 'PROPOSE', message: 'x' });
  assert.strictEqual(parseNegotiationTurn(raw, 'MERCHANT').ok, false);
});

test('ACCEPT with a proposal present is rejected', () => {
  const raw = JSON.stringify({
    action: 'ACCEPT',
    message: 'x',
    proposal: { strategy: 'DIRECT', lineItems: [{ productId: validId(), quantity: 1 }], explanation: 'x' },
  });
  assert.strictEqual(parseNegotiationTurn(raw, 'MERCHANT').ok, false);
});

test('WALK_AWAY with a proposal present is rejected', () => {
  const raw = JSON.stringify({
    action: 'WALK_AWAY',
    message: 'x',
    proposal: { strategy: 'DIRECT', lineItems: [{ productId: validId(), quantity: 1 }], explanation: 'x' },
  });
  assert.strictEqual(parseNegotiationTurn(raw, 'MERCHANT').ok, false);
});

// --- Malformed: delegates to the exact same AgentProposal field rules -----

test('an invalid strategy inside the embedded proposal is rejected', () => {
  const result = parseNegotiationTurn(validProposeJson({ proposal: { strategy: 'GIVE_AWAY', lineItems: [], explanation: 'x' } }), 'MERCHANT');
  assert.strictEqual(result.ok, false);
});

test('an invalidly-formatted productId inside the embedded proposal is rejected', () => {
  const result = parseNegotiationTurn(
    validProposeJson({ proposal: { strategy: 'DIRECT', lineItems: [{ productId: 'not-an-id', quantity: 1 }], explanation: 'x' } }),
    'MERCHANT',
  );
  assert.strictEqual(result.ok, false);
});

test('a hallucinated trusted field inside the embedded proposal never survives into the parsed turn', () => {
  const raw = JSON.stringify({
    action: 'PROPOSE',
    message: 'x',
    proposal: {
      strategy: 'DIRECT',
      lineItems: [{ productId: validId(), quantity: 1 }],
      explanation: 'x',
      finalAmount: 1,
      unitPrice: 1,
      policyPassed: true,
    },
  });

  const result = parseNegotiationTurn(raw, 'MERCHANT');

  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  const keys = Object.keys(result.turn.proposal!);
  for (const untrusted of ['finalAmount', 'unitPrice', 'policyPassed']) {
    assert.ok(!keys.includes(untrusted), `untrusted field "${untrusted}" leaked into the parsed turn's proposal`);
  }
});

test('agentEstimate/proposedDiscountPercentage are carried through as advisory, unmodified', () => {
  const raw = validProposeJson({
    proposal: {
      strategy: 'DISCOUNT',
      lineItems: [{ productId: validId(), quantity: 1 }],
      explanation: 'x',
      proposedDiscountPercentage: 5,
      agentEstimate: { expectedMarginPercent: 22 },
    },
  });

  const result = parseNegotiationTurn(raw, 'MERCHANT');

  assert.strictEqual(result.ok, true);
  if (!result.ok) return;
  assert.strictEqual(result.turn.proposal?.proposedDiscountPercentage, 5);
  assert.strictEqual(result.turn.proposal?.agentEstimate?.expectedMarginPercent, 22);
});

test('does not mutate the raw string it is given', () => {
  const raw = validProposeJson();
  const snapshot = `${raw}`;

  parseNegotiationTurn(raw, 'MERCHANT');

  assert.strictEqual(raw, snapshot);
});
