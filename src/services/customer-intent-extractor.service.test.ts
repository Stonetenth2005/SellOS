import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import type { extractCustomerIntentFields as ExtractFn } from './customer-intent-extractor.service';
import type { LlmCompletionRequest, LlmCompletionResult, LlmProvider } from '../types/llm-provider.types';

let extractCustomerIntentFields: typeof ExtractFn;

before(async () => {
  ({ extractCustomerIntentFields } = await import('./customer-intent-extractor.service.js'));
});

class ScriptedProvider implements LlmProvider {
  public receivedPrompts: LlmCompletionRequest[] = [];
  constructor(private readonly raw: string) {}
  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    this.receivedPrompts.push(request);
    return { raw: this.raw };
  }
}

class FailingProvider implements LlmProvider {
  async complete(): Promise<LlmCompletionResult> {
    throw new Error('upstream Groq failure');
  }
}

test('extracts query + maxBudget + currency for "wireless headphones under ₹4,800"', async () => {
  const provider = new ScriptedProvider(
    JSON.stringify({ query: 'wireless headphones', maxBudget: 4800, currency: 'INR', preferences: null, quantity: null }),
  );
  const outcome = await extractCustomerIntentFields({ message: 'I want good wireless headphones under ₹4,800' }, provider);

  assert.strictEqual(outcome.kind, 'EXTRACTED');
  if (outcome.kind === 'EXTRACTED') {
    assert.strictEqual(outcome.fields.query, 'wireless headphones');
    assert.strictEqual(outcome.fields.maxBudget, 480000);
    assert.strictEqual(outcome.fields.currency, 'INR');
  }
});

test('extracts a preference for "running shoes under ₹6,000 with good cushioning"', async () => {
  const provider = new ScriptedProvider(
    JSON.stringify({ query: 'running shoes', maxBudget: 600000, currency: 'INR', preferences: ['good cushioning'], quantity: null }),
  );
  const outcome = await extractCustomerIntentFields({ message: 'running shoes under ₹6,000 with good cushioning' }, provider);

  assert.strictEqual(outcome.kind, 'EXTRACTED');
  if (outcome.kind === 'EXTRACTED') {
    assert.deepStrictEqual(outcome.fields.preferences, ['good cushioning']);
  }
});

test('extracts quantity for "buy 2 keyboards under ₹5,000"', async () => {
  const provider = new ScriptedProvider(
    JSON.stringify({ query: 'keyboards', maxBudget: 500000, currency: 'INR', preferences: null, quantity: 2 }),
  );
  const outcome = await extractCustomerIntentFields({ message: 'buy 2 keyboards under ₹5,000' }, provider);

  assert.strictEqual(outcome.kind, 'EXTRACTED');
  if (outcome.kind === 'EXTRACTED') {
    assert.strictEqual(outcome.fields.quantity, 2);
  }
});

test('never invents a budget for "I want wireless headphones" (no amount mentioned)', async () => {
  const provider = new ScriptedProvider(
    JSON.stringify({ query: 'wireless headphones', maxBudget: null, currency: null, preferences: null, quantity: null }),
  );
  const outcome = await extractCustomerIntentFields({ message: 'I want wireless headphones' }, provider);

  assert.strictEqual(outcome.kind, 'EXTRACTED');
  if (outcome.kind === 'EXTRACTED') {
    assert.strictEqual(outcome.fields.maxBudget, undefined);
    assert.strictEqual(outcome.fields.query, 'wireless headphones');
  }
});

test('a vague product request extracts no query at all', async () => {
  const provider = new ScriptedProvider(JSON.stringify({ query: null, maxBudget: null, currency: null, preferences: null, quantity: null }));
  const outcome = await extractCustomerIntentFields({ message: 'I want to buy something nice' }, provider);

  assert.strictEqual(outcome.kind, 'EXTRACTED');
  if (outcome.kind === 'EXTRACTED') {
    assert.strictEqual(outcome.fields.query, undefined);
  }
});

test('malformed LLM JSON degrades to empty fields rather than crashing', async () => {
  const provider = new ScriptedProvider('this is not json at all {{{');
  const outcome = await extractCustomerIntentFields({ message: 'I want shoes' }, provider);

  assert.strictEqual(outcome.kind, 'EXTRACTED');
  if (outcome.kind === 'EXTRACTED') {
    assert.deepStrictEqual(outcome.fields, {});
  }
});

test('unexpected/extra fields from the LLM (e.g. a hallucinated productId) are never read', async () => {
  const provider = new ScriptedProvider(
    JSON.stringify({ query: 'headphones', maxBudget: 4800, productId: '507f1f77bcf86cd799439011', finalAmount: 1 }),
  );
  const outcome = await extractCustomerIntentFields({ message: 'headphones under 4800' }, provider);

  assert.strictEqual(outcome.kind, 'EXTRACTED');
  if (outcome.kind === 'EXTRACTED') {
    assert.strictEqual((outcome.fields as unknown as Record<string, unknown>).productId, undefined);
  }
});

test('an out-of-range value from the LLM (negative budget) is dropped, not propagated', async () => {
  const provider = new ScriptedProvider(JSON.stringify({ query: 'shoes', maxBudget: -500 }));
  const outcome = await extractCustomerIntentFields({ message: 'shoes for negative five hundred' }, provider);

  assert.strictEqual(outcome.kind, 'EXTRACTED');
  if (outcome.kind === 'EXTRACTED') {
    assert.strictEqual(outcome.fields.maxBudget, undefined);
  }
});

test('a provider failure surfaces as PROVIDER_ERROR, not a thrown exception', async () => {
  const outcome = await extractCustomerIntentFields({ message: 'I want shoes' }, new FailingProvider());
  assert.strictEqual(outcome.kind, 'PROVIDER_ERROR');
});

test('the raw customer message is passed to the provider as data, and the system prompt states the extraction rules', async () => {
  const provider = new ScriptedProvider(JSON.stringify({ query: 'headphones' }));
  await extractCustomerIntentFields({ message: 'I want headphones' }, provider);

  assert.strictEqual(provider.receivedPrompts.length, 1);
  const { systemPrompt, userPrompt } = provider.receivedPrompts[0];
  assert.ok(systemPrompt.toLowerCase().includes('never invent'));
  assert.ok(userPrompt.includes('I want headphones'));
});
