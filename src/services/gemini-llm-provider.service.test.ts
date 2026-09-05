import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { GeminiLlmProvider as GeminiLlmProviderClass, GeminiGenerateContentClient } from './gemini-llm-provider.service';
import type { proposeCommercialDecision as ProposeFn } from './commercial-agent.service';
import type { LlmProvider } from '../types/llm-provider.types';
import type { DecisionInput, DecisionPolicy, DecisionProduct } from '../types/decision-contract.types';
import type { runCommercialDecisionPipeline as RunPipelineFn } from './commercial-decision-pipeline.service';
import type { Offer as OfferModel } from '../models/offer.model';

// GeminiLlmProvider/proposeCommercialDecision are deliberately NOT imported
// for real at the top level here — gemini-llm-provider.service.ts imports
// ../config, which snapshots process.env.MONGODB_URI at first load. Doing
// that before connectTestDatabase() below overrides it would connect this
// suite (and its disconnectTestDatabase() -> dropDatabase()) to the REAL
// dev database instead of an isolated scratch one. Every real import here
// is dynamic, inside before(), after the override — the same pattern every
// other *.test.ts file in this codebase already follows.
let GeminiLlmProvider: typeof GeminiLlmProviderClass;
let proposeCommercialDecision: typeof ProposeFn;
let runCommercialDecisionPipeline: typeof RunPipelineFn;
let Offer: typeof OfferModel;

before(async () => {
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('gemini-llm-provider');

  ({ GeminiLlmProvider } = await import('./gemini-llm-provider.service.js'));
  ({ proposeCommercialDecision } = await import('./commercial-agent.service.js'));
  ({ runCommercialDecisionPipeline } = await import('./commercial-decision-pipeline.service.js'));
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
    allowedStrategies: ['DIRECT', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT', 'NONE'],
    requiresCustomerApproval: true,
    ...overrides,
  };
}

function buildProduct(overrides: Partial<DecisionProduct> = {}): DecisionProduct {
  return {
    productId: new Types.ObjectId(),
    name: 'Headphones',
    category: 'Audio',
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

function buildDecisionInput(products: DecisionProduct[], policyOverrides: Partial<DecisionPolicy> = {}): DecisionInput {
  return {
    merchantId: new Types.ObjectId(),
    merchant: { businessObjective: 'BALANCED', currency: 'INR' },
    policy: buildPolicy(policyOverrides),
    requestedItems: products.map((p) => ({ productId: p.productId, quantity: 1 })),
    products,
  };
}

// A fake client satisfying only the narrow shape GeminiLlmProvider actually
// needs — never the real @google/genai SDK, and never any network call.
class FakeGeminiClient implements GeminiGenerateContentClient {
  public lastParams: Parameters<GeminiGenerateContentClient['generateContent']>[0] | undefined;

  constructor(private readonly response: { text?: string } | (() => Promise<{ text?: string }>)) {}

  async generateContent(
    params: Parameters<GeminiGenerateContentClient['generateContent']>[0],
  ): Promise<{ text?: string }> {
    this.lastParams = params;
    return typeof this.response === 'function' ? this.response() : this.response;
  }
}

class RejectingGeminiClient implements GeminiGenerateContentClient {
  constructor(private readonly error: Error) {}
  async generateContent(): Promise<{ text?: string }> {
    throw this.error;
  }
}

class SlowGeminiClient implements GeminiGenerateContentClient {
  constructor(
    private readonly text: string,
    private readonly delayMs: number,
  ) {}
  generateContent(): Promise<{ text?: string }> {
    return new Promise((resolve) => setTimeout(() => resolve({ text: this.text }), this.delayMs));
  }
}

// --- 1. Implements LlmProvider ----------------------------------------------

test('1. GeminiLlmProvider implements the LlmProvider interface', () => {
  const provider: LlmProvider = new GeminiLlmProvider(new FakeGeminiClient({ text: '{}' }));
  assert.strictEqual(typeof provider.complete, 'function');
});

// --- 2. Successful response becomes {raw} -----------------------------------

test('2. a successful client response becomes { raw: <text> }, nothing else', async () => {
  const client = new FakeGeminiClient({
    text: '{"strategy":"NONE","lineItems":[],"explanation":"test"}',
    // Simulate realistic extra fields a real Gemini response would carry —
    // usage stats, safety ratings, model version — that must never leak
    // beyond `raw`.
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
    modelVersion: 'gemini-2.5-flash-001',
    candidates: [{ safetyRatings: [{ category: 'HARM', probability: 'NEGLIGIBLE' }] }],
  } as { text?: string });
  const provider = new GeminiLlmProvider(client);

  const result = await provider.complete({ systemPrompt: 'system', userPrompt: 'user' });

  assert.deepStrictEqual(result, { raw: '{"strategy":"NONE","lineItems":[],"explanation":"test"}' });
  assert.deepStrictEqual(Object.keys(result), ['raw']);
});

test('2b. the system prompt and user prompt are forwarded to the client as systemInstruction/contents', async () => {
  const client = new FakeGeminiClient({ text: '{}' });
  const provider = new GeminiLlmProvider(client);

  await provider.complete({ systemPrompt: 'be careful', userPrompt: 'the context json' });

  assert.strictEqual(client.lastParams?.contents, 'the context json');
  assert.strictEqual(client.lastParams?.config?.systemInstruction, 'be careful');
});

test('2c. the model requests JSON output without relying on it as a security boundary', async () => {
  const client = new FakeGeminiClient({ text: '{}' });
  const provider = new GeminiLlmProvider(client);

  await provider.complete({ systemPrompt: 's', userPrompt: 'u' });

  assert.strictEqual(client.lastParams?.config?.responseMimeType, 'application/json');
  assert.strictEqual(client.lastParams?.model, 'gemini-3.6-flash');
});

// --- 3. API/provider failure propagates as an error -------------------------

test('3. a client rejection propagates as an error out of complete()', async () => {
  const client = new RejectingGeminiClient(new Error('upstream 503'));
  const provider = new GeminiLlmProvider(client);

  await assert.rejects(() => provider.complete({ systemPrompt: 's', userPrompt: 'u' }), /upstream 503/);
});

test('3b. a response with no text content is treated as a failure, not a silent empty proposal', async () => {
  const client = new FakeGeminiClient({});
  const provider = new GeminiLlmProvider(client);

  await assert.rejects(() => provider.complete({ systemPrompt: 's', userPrompt: 'u' }));
});

// --- 4. Timeout propagates through commercial-agent.service.ts's existing wrapper --

test('4. a slow Gemini-backed provider still produces PROVIDER_ERROR via the existing timeout wrapper', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const client = new SlowGeminiClient('{"strategy":"NONE","lineItems":[],"explanation":"too slow"}', 200);
  const provider = new GeminiLlmProvider(client);

  const outcome = await proposeCommercialDecision(input, provider, { timeoutMs: 20 });

  assert.strictEqual(outcome.kind, 'PROVIDER_ERROR');
});

// --- 5. Existing malformed-output handling still works ----------------------

test('5. non-JSON text from the Gemini-backed provider is still reported as MALFORMED', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const client = new FakeGeminiClient({ text: 'Sure! Here is my recommendation: a 10% discount.' });
  const provider = new GeminiLlmProvider(client);

  const outcome = await proposeCommercialDecision(input, provider);

  assert.strictEqual(outcome.kind, 'MALFORMED');
});

// --- 6. Existing grounding/validation pipeline remains unchanged ------------

test('6. a valid, grounded proposal from the Gemini-backed provider still reaches a persisted Offer', async () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product]);
  const client = new FakeGeminiClient({
    text: JSON.stringify({
      strategy: 'DIRECT',
      lineItems: [{ productId: product.productId.toString(), quantity: 1 }],
      explanation: 'Direct purchase, from Gemini.',
    }),
  });
  const provider = new GeminiLlmProvider(client);

  const outcome = await runCommercialDecisionPipeline(input, provider);

  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind !== 'OFFER_CREATED') return;
  assert.strictEqual(outcome.offer.originalAmount, 100000);
  const stored = await Offer.findById(outcome.offer._id);
  assert.strictEqual(stored?.status, 'VALIDATED');
});

test('6b. an ungrounded proposal from the Gemini-backed provider is still rejected by the Candidate Matcher', async () => {
  const product = buildProduct();
  const input = buildDecisionInput([product]);
  const client = new FakeGeminiClient({
    text: JSON.stringify({
      strategy: 'DIRECT',
      lineItems: [{ productId: new Types.ObjectId().toString(), quantity: 1 }], // hallucinated
      explanation: 'Nonexistent product.',
    }),
  });
  const provider = new GeminiLlmProvider(client);

  const outcome = await runCommercialDecisionPipeline(input, provider);

  assert.strictEqual(outcome.kind, 'UNGROUNDED');
});

// --- 7. No provider-specific data reaches Offer persistence -----------------

test('7. Gemini-specific response metadata never reaches the persisted Offer', async () => {
  const product = buildProduct({ price: 100000, cost: 50000 });
  const input = buildDecisionInput([product]);
  const client = new FakeGeminiClient({
    text: JSON.stringify({
      strategy: 'DIRECT',
      lineItems: [{ productId: product.productId.toString(), quantity: 1 }],
      explanation: 'Direct purchase.',
    }),
    usageMetadata: { promptTokenCount: 42 },
    modelVersion: 'gemini-2.5-flash-001',
  } as { text?: string });
  const provider = new GeminiLlmProvider(client);

  const outcome = await runCommercialDecisionPipeline(input, provider);

  assert.strictEqual(outcome.kind, 'OFFER_CREATED');
  if (outcome.kind !== 'OFFER_CREATED') return;
  const stored = await Offer.findById(outcome.offer._id);
  const serialized = JSON.stringify(stored);
  assert.ok(!serialized?.includes('usageMetadata'));
  assert.ok(!serialized?.includes('modelVersion'));
  assert.ok(!serialized?.includes('gemini-2.5-flash-001'));
});
