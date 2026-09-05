import Groq from 'groq-sdk';
import { env } from '../config';
import { LlmCompletionRequest, LlmCompletionResult, LlmProvider } from '../types/llm-provider.types';

/**
 * `llama-3.3-70b-versatile` was the first choice (Groq's general-purpose
 * instruction-following model per their docs) but a LIVE call against this
 * account's actual API — `GET https://api.groq.com/openai/v1/models` —
 * returned `model_not_found` for it: Groq's real, current catalog for this
 * key no longer includes any plain llama-3.x model at all (docs and the
 * groq-sdk@1.6.0 bundled type union both still list it — stale). The live
 * model list actually available: `openai/gpt-oss-20b`, `openai/gpt-oss-120b`,
 * `openai/gpt-oss-safeguard-20b`, `qwen/qwen3.6-27b`, `qwen/qwen3.8-27b`,
 * `groq/compound(-mini)`, plus speech/guard models irrelevant here.
 *
 * `openai/gpt-oss-120b` was chosen from that live list: Groq's own
 * structured-outputs docs name it (alongside `-20b` and `qwen/qwen3.8-27b`)
 * as one of only three models with *strict* JSON-schema adherence — the
 * strongest available signal for "reliable structured JSON," even though
 * this provider itself only requests the plainer `json_object` mode (below).
 * All Groq models support `response_format: {type: 'json_object'}`, which is
 * what's actually used — the stricter `json_schema` mode was deliberately
 * NOT used, to avoid duplicating our own parser's schema in Groq-specific
 * form; plain JSON-object mode plus the existing prompt-based schema
 * description (unchanged — see negotiation.service.ts/
 * commercial-agent.service.ts) works identically to how the Gemini provider
 * requests JSON without relying on it as a security boundary.
 */
const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';

/**
 * The ONLY shape GroqLlmProvider depends on — deliberately not the full
 * `Groq` SDK client class (which exposes batches/embeddings/files/models/
 * audio, entirely unrelated to a chat completion). Mirrors
 * gemini-llm-provider.service.ts's GeminiGenerateContentClient isolation
 * pattern exactly: a real `Groq` instance's `.chat` satisfies this
 * structurally (verified against groq-sdk@1.6.0's own bundled type
 * declarations, not guessed), so `createGroqProviderFromEnv` passes it
 * straight through without a cast; tests inject a plain fake with no SDK or
 * network involved.
 */
export interface GroqChatClient {
  chat: {
    completions: {
      create(params: {
        model: string;
        messages: Array<{ role: 'system' | 'user'; content: string }>;
        response_format?: { type: 'json_object' };
      }): Promise<{ choices: Array<{ message: { content: string | null } }> }>;
    };
  };
}

/**
 * The one and only place the `groq-sdk` package is imported in this
 * codebase (mirrors gemini-llm-provider.service.ts §13/§14 — the
 * LlmProvider abstraction exists exactly so a second provider can be added
 * this way). Implements `LlmProvider` — nothing outside this file ever sees
 * a Groq-specific type; `complete()` returns only `{ raw: string }`,
 * discarding every other field a real response carries (usage stats, model/
 * system fingerprint, executed_tools, etc.).
 *
 * Sends the existing systemPrompt/userPrompt unchanged, as a standard
 * system+user chat message pair — no negotiation/agent prompt content is
 * altered for Groq. Requests `response_format: {type: 'json_object'}` as a
 * strong preference, never as a security boundary — the existing parser
 * (agent-proposal-parser.service.ts / negotiation-turn-parser.service.ts,
 * both unchanged) remains the sole authority on whether the response is
 * actually valid. This class does no parsing, grounding, or economic
 * calculation of any kind.
 *
 * Carries no timeout logic of its own — commercial-agent.service.ts's and
 * negotiation.service.ts's existing `withTimeout` wrappers already apply
 * uniformly to any `LlmProvider`, Groq-backed or not.
 */
export class GroqLlmProvider implements LlmProvider {
  constructor(
    private readonly client: GroqChatClient,
    private readonly model: string = DEFAULT_GROQ_MODEL,
  ) {}

  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    const completion = await this.client.chat.completions.create({
      model: this.model,
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt },
      ],
      response_format: { type: 'json_object' },
    });

    const content = completion.choices[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new Error('Groq response contained no message content.');
    }

    return { raw: content };
  }
}

/**
 * Wires a real `Groq` SDK client to `GroqLlmProvider`, reading credentials
 * exclusively from `env.groqApiKey` (src/config/env.config.ts) — never
 * hardcoded, never read from `process.env` directly here. Throws only when
 * actually called, never at module load — most of the app, and the entire
 * automated test suite, never call this and so never require a real Groq
 * API key. `env.groqModel` overrides the default model if set.
 */
export function createGroqProviderFromEnv(): GroqLlmProvider {
  if (!env.groqApiKey) {
    throw new Error('Missing required environment variable: GROQ_API_KEY (required to construct GroqLlmProvider).');
  }

  const client = new Groq({ apiKey: env.groqApiKey });
  return new GroqLlmProvider(client, env.groqModel || DEFAULT_GROQ_MODEL);
}
