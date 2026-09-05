/**
 * Manual smoke test for the real Groq provider — NOT part of the automated
 * test suite (this file does not match `src/**\/*.test.ts`, so `npm test`
 * never picks it up, and it makes a real network call).
 *
 * Run explicitly, with a real key set:
 *   GROQ_API_KEY=... npx tsx src/scripts/smoke-test-groq.ts
 * or (after `npm install`):
 *   npm run smoke:groq
 *
 * Only exercises the provider boundary itself, mirroring smoke-test-gemini.ts —
 * not the Candidate Matcher, Validator, or Offer Service.
 */
import { createGroqProviderFromEnv } from '../services/groq-llm-provider.service';
import { logger } from '../utils/logger';

async function main(): Promise<void> {
  if (!process.env.GROQ_API_KEY) {
    logger.error('GROQ_API_KEY is not set — skipping. Set it to run this smoke test.');
    process.exitCode = 1;
    return;
  }

  const provider = createGroqProviderFromEnv();

  const start = Date.now();
  const result = await provider.complete({
    systemPrompt: 'Respond with exactly one JSON object: {"ok": true}. No prose, no markdown fences.',
    userPrompt: 'Confirm you are reachable.',
  });
  const elapsedMs = Date.now() - start;

  logger.info(`Groq provider raw response (${elapsedMs}ms): ${result.raw}`);

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.raw);
  } catch {
    logger.error('Response was not valid JSON — the model did not follow the requested format this time.');
    process.exitCode = 1;
    return;
  }

  logger.info(`Parsed JSON: ${JSON.stringify(parsed)}`);
  logger.info('Smoke test passed: GroqLlmProvider completed a real round trip.');
}

main().catch((error) => {
  logger.error('Groq smoke test failed', error);
  process.exitCode = 1;
});
