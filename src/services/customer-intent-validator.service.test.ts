import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import type {
  sanitizeExtractedFields as SanitizeFn,
  mergeIntentFields as MergeFn,
  resolveCustomerIntent as ResolveFn,
} from './customer-intent-validator.service';

let sanitizeExtractedFields: typeof SanitizeFn;
let mergeIntentFields: typeof MergeFn;
let resolveCustomerIntent: typeof ResolveFn;

before(async () => {
  ({ sanitizeExtractedFields, mergeIntentFields, resolveCustomerIntent } = await import(
    './customer-intent-validator.service.js'
  ));
});

// --- sanitizeExtractedFields: deterministic validation, never trusts the LLM's JSON shape --

test('sanitizeExtractedFields: accepts a well-formed set of fields, converting the LLM\'s major-unit budget to minor units', () => {
  // The extractor's system prompt instructs the LLM to report maxBudget in
  // the SAME MAJOR currency unit the customer used (e.g. 4800 for "₹4,800")
  // — sanitizeExtractedFields is the one place that converts this into the
  // minor-unit representation every other monetary field in the system uses.
  const result = sanitizeExtractedFields({
    query: 'wireless headphones',
    maxBudget: 4800,
    currency: 'inr',
    preferences: ['long battery life'],
    quantity: 1,
  });
  assert.strictEqual(result.query, 'wireless headphones');
  assert.strictEqual(result.maxBudget, 480000);
  assert.strictEqual(result.currency, 'INR');
  assert.deepStrictEqual(result.preferences, ['long battery life']);
  assert.strictEqual(result.quantity, 1);
});

test('REGRESSION: "wireless earbuds under ₹2,500" — the LLM-reported major-unit budget converts to 250000 minor units, not a bare passthrough of 2500', () => {
  // Found via live end-to-end validation against a real Groq call: the
  // extractor's prompt asks for major units, but this function used to pass
  // the number straight through, so a real ₹2,500 budget was silently
  // treated as ₹25.00 and no product could ever match.
  const result = sanitizeExtractedFields({ query: 'wireless earbuds', maxBudget: 2500 });
  assert.strictEqual(result.maxBudget, 250000);
});

test('sanitizeExtractedFields: rejects a negative budget (drops the field, does not crash)', () => {
  const result = sanitizeExtractedFields({ query: 'shoes', maxBudget: -100 });
  assert.strictEqual(result.maxBudget, undefined);
  assert.strictEqual(result.query, 'shoes');
});

test('sanitizeExtractedFields: rejects a zero budget', () => {
  const result = sanitizeExtractedFields({ query: 'shoes', maxBudget: 0 });
  assert.strictEqual(result.maxBudget, undefined);
});

test('sanitizeExtractedFields: rejects NaN and Infinity budgets', () => {
  assert.strictEqual(sanitizeExtractedFields({ maxBudget: NaN }).maxBudget, undefined);
  assert.strictEqual(sanitizeExtractedFields({ maxBudget: Infinity }).maxBudget, undefined);
  assert.strictEqual(sanitizeExtractedFields({ maxBudget: -Infinity }).maxBudget, undefined);
});

test('sanitizeExtractedFields: rejects an absurdly large budget', () => {
  const result = sanitizeExtractedFields({ maxBudget: 999_999_999_999 });
  assert.strictEqual(result.maxBudget, undefined);
});

test('sanitizeExtractedFields: accepts a fractional major-unit budget (e.g. ₹4,800.50) and rounds to the nearest paisa', () => {
  const result = sanitizeExtractedFields({ maxBudget: 4800.5 });
  assert.strictEqual(result.maxBudget, 480050);
});

test('sanitizeExtractedFields: rejects an invalid currency code, keeps other fields', () => {
  const result = sanitizeExtractedFields({ query: 'shoes', currency: 'not-a-currency' });
  assert.strictEqual(result.currency, undefined);
  assert.strictEqual(result.query, 'shoes');
});

test('sanitizeExtractedFields: rejects a negative/zero/non-integer quantity', () => {
  assert.strictEqual(sanitizeExtractedFields({ quantity: -1 }).quantity, undefined);
  assert.strictEqual(sanitizeExtractedFields({ quantity: 0 }).quantity, undefined);
  assert.strictEqual(sanitizeExtractedFields({ quantity: 1.5 }).quantity, undefined);
});

test('sanitizeExtractedFields: rejects an absurdly large quantity', () => {
  assert.strictEqual(sanitizeExtractedFields({ quantity: 100000 }).quantity, undefined);
});

test('sanitizeExtractedFields: accepts a valid quantity for "buy 2 keyboards under ₹5,000"', () => {
  assert.strictEqual(sanitizeExtractedFields({ query: 'keyboards', quantity: 2, maxBudget: 5000 }).quantity, 2);
});

test('sanitizeExtractedFields: bounds preferences count and length, drops non-strings', () => {
  const result = sanitizeExtractedFields({
    preferences: ['a'.repeat(200), 'good', 123, 'p3', 'p4', 'p5', 'p6', 'p7'],
  });
  assert.ok(result.preferences);
  assert.ok(result.preferences!.length <= 5);
  assert.ok(result.preferences!.every((p) => p.length <= 100));
  assert.ok(!result.preferences!.includes(123 as unknown as string));
});

test('sanitizeExtractedFields: rejects an overlong query', () => {
  const result = sanitizeExtractedFields({ query: 'x'.repeat(500) });
  assert.strictEqual(result.query, undefined);
});

test('sanitizeExtractedFields: never invents a value for an absent field', () => {
  const result = sanitizeExtractedFields({});
  assert.strictEqual(result.query, undefined);
  assert.strictEqual(result.maxBudget, undefined);
  assert.strictEqual(result.currency, undefined);
  assert.strictEqual(result.preferences, undefined);
  assert.strictEqual(result.quantity, undefined);
});

test('sanitizeExtractedFields: ignores unexpected/extra fields entirely (allow-list only)', () => {
  const result = sanitizeExtractedFields({
    query: 'headphones',
    productId: '507f1f77bcf86cd799439011',
    finalAmount: 1,
    status: 'READY',
  } as unknown as Record<string, unknown>);
  assert.strictEqual(result.query, 'headphones');
  assert.strictEqual((result as unknown as Record<string, unknown>).productId, undefined);
  assert.strictEqual((result as unknown as Record<string, unknown>).finalAmount, undefined);
});

// --- mergeIntentFields: preserves prior turns, never restarts the conversation --------

test('mergeIntentFields: a fresh extraction fills in previously-missing fields without losing prior ones', () => {
  const previous = { query: 'running shoes' };
  const extracted = { maxBudget: 600000, currency: 'INR' };
  const merged = mergeIntentFields(previous, extracted);
  assert.strictEqual(merged.query, 'running shoes');
  assert.strictEqual(merged.maxBudget, 600000);
});

test('mergeIntentFields: with no previous state, the extracted fields pass through unchanged', () => {
  const merged = mergeIntentFields(undefined, { query: 'shoes' });
  assert.deepStrictEqual(merged, { query: 'shoes' });
});

// --- resolveCustomerIntent: the deterministic READY/NEEDS_CLARIFICATION decision -------

test('resolveCustomerIntent: a sufficiently specific request is READY without unnecessary clarification', () => {
  const intent = resolveCustomerIntent({ query: 'running shoes', maxBudget: 600000, preferences: ['good cushioning'] });
  assert.strictEqual(intent.status, 'READY');
  if (intent.status === 'READY') {
    assert.strictEqual(intent.query, 'running shoes');
    assert.strictEqual(intent.maxBudget, 600000);
    assert.strictEqual(intent.currency, 'INR');
    assert.deepStrictEqual(intent.preferences, ['good cushioning']);
    assert.strictEqual(intent.quantity, 1);
  }
});

test('resolveCustomerIntent: missing query asks for it, without inventing a category', () => {
  const intent = resolveCustomerIntent({});
  assert.strictEqual(intent.status, 'NEEDS_CLARIFICATION');
  if (intent.status === 'NEEDS_CLARIFICATION') {
    assert.deepStrictEqual(intent.missing, ['query']);
    assert.ok(intent.question.length > 0);
  }
});

test('resolveCustomerIntent: query present but budget missing asks for budget (the pipeline genuinely requires it)', () => {
  const intent = resolveCustomerIntent({ query: 'running shoes' });
  assert.strictEqual(intent.status, 'NEEDS_CLARIFICATION');
  if (intent.status === 'NEEDS_CLARIFICATION') {
    assert.deepStrictEqual(intent.missing, ['maxBudget']);
    assert.ok(intent.question.toLowerCase().includes('budget'));
    assert.ok(intent.question.includes('running shoes'), 'the question should reference what was already understood');
  }
});

test('resolveCustomerIntent: "buy 2 keyboards under ₹5,000" is READY with quantity 2', () => {
  const intent = resolveCustomerIntent({ query: 'keyboards', maxBudget: 500000, quantity: 2 });
  assert.strictEqual(intent.status, 'READY');
  if (intent.status === 'READY') {
    assert.strictEqual(intent.quantity, 2);
  }
});

test('resolveCustomerIntent: a clarification carries forward everything already gathered', () => {
  const intent = resolveCustomerIntent({ query: 'running shoes', preferences: ['good cushioning'] });
  assert.strictEqual(intent.status, 'NEEDS_CLARIFICATION');
  if (intent.status === 'NEEDS_CLARIFICATION') {
    assert.strictEqual(intent.partial.query, 'running shoes');
    assert.deepStrictEqual(intent.partial.preferences, ['good cushioning']);
  }
});
