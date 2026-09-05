import { GoogleGenAI } from '@google/genai';
import { env } from '../config';
import { LlmCompletionRequest, LlmCompletionResult, LlmProvider } from '../types/llm-provider.types';

/**
 * Updated during live end-to-end verification (docs/decision-contract.md's
 * working-demo Step 1 notes): the live Gemini API rejected `gemini-2.5-flash`
 * for this API key with a 404 — `"This model models/gemini-2.5-flash is no
 * longer available to new users. Please update your code to use
 * models/gemini-3.6-flash..."` — even though it was the current model per
 * the SDK docs at the time Stage C verified usage. Confirmed working
 * end-to-end against the real API with `gemini-3.6-flash`. If this model is
 * ever retired too, the fix is the same: read the API's own error message,
 * don't guess.
 */
const GEMINI_MODEL = 'gemini-3.6-flash';

/**
 * The ONLY shape GeminiLlmProvider depends on — deliberately not the real
 * @google/genai `Models` class. This keeps the constructor injectable with a
 * plain fake in tests (no network, no SDK mocking machinery needed) and
 * keeps the real SDK's types from leaking any further than this file: the
 * real `ai.models` object satisfies this interface structurally, so
 * `createGeminiProviderFromEnv` can pass it straight through without a cast.
 */
export interface GeminiGenerateContentClient {
  generateContent(params: {
    model: string;
    contents: string;
    config?: { systemInstruction?: string; responseMimeType?: string };
  }): Promise<{ text?: string }>;
}

/**
 * The one and only place `@google/genai` is imported in this codebase (see
 * docs/decision-contract.md §13/§14 — the LlmProvider abstraction exists
 * exactly so this is possible). Implements `LlmProvider` — nothing outside
 * this file ever sees a Gemini-specific type; `complete()` returns only
 * `{ raw: string }`, discarding every other field a real response carries
 * (usage metadata, safety ratings, model version, etc.) — see
 * gemini-llm-provider.service.test.ts's test 7 for what this isolation
 * actually guarantees end-to-end.
 *
 * Requests `responseMimeType: 'application/json'` as a strong preference,
 * never as a security boundary — agent-proposal-parser.service.ts remains
 * the sole authority on whether the response is actually a valid
 * AgentProposal (§13.5/§13.6, unchanged). This class does no parsing,
 * grounding, or economic calculation of any kind.
 *
 * Carries no timeout logic of its own — commercial-agent.service.ts's
 * existing `withTimeout` wrapper already applies uniformly to any
 * `LlmProvider`, Gemini-backed or not (§13's Stage A, unchanged).
 */
export class GeminiLlmProvider implements LlmProvider {
  constructor(
    private readonly client: GeminiGenerateContentClient,
    private readonly model: string = GEMINI_MODEL,
  ) {}

  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    const response = await this.client.generateContent({
      model: this.model,
      contents: request.userPrompt,
      config: {
        systemInstruction: request.systemPrompt,
        responseMimeType: 'application/json',
      },
    });

    if (typeof response.text !== 'string') {
      throw new Error('Gemini response contained no text content.');
    }

    return { raw: response.text };
  }
}

/**
 * Wires a real `GoogleGenAI` client to `GeminiLlmProvider`, reading the API
 * key exclusively from `env.geminiApiKey` (src/config/env.config.ts) — never
 * hardcoded, never read from `process.env` directly here. Throws only when
 * actually called, never at module load — most of the app, and the entire
 * automated test suite, never call this and so never require the key.
 */
export function createGeminiProviderFromEnv(): GeminiLlmProvider {
  if (!env.geminiApiKey) {
    throw new Error(
      'Missing required environment variable: GEMINI_API_KEY (required to construct GeminiLlmProvider).',
    );
  }

  const ai = new GoogleGenAI({ apiKey: env.geminiApiKey });
  return new GeminiLlmProvider(ai.models);
}
