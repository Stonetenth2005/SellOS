/**
 * Manual smoke test for the real Gemini provider — NOT part of the
 * automated test suite (this file does not match `src/**\/*.test.ts`, so
 * `npm test` never picks it up, and it makes a real network call).
 *
 * Run explicitly, with a real key set:
 *   GEMINI_API_KEY=... npx tsx src/scripts/smoke-test-gemini.ts
 * or (after `npm install`):
 *   npm run smoke:gemini
 *
 * Exits 0 on a successful round trip through GeminiLlmProvider (proving the
 * real SDK call, the model id, and the { raw } boundary all actually work
 * against the live API), exits 1 otherwise. Does not touch the Candidate
 * Matcher, Validator, or Offer Service — this only exercises the provider
 * boundary itself (docs/decision-contract.md §13/§14).
 */
import { createGeminiProviderFromEnv } from '../services/gemini-llm-provider.service';
import { logger } from '../utils/logger';

async function main(): Promise<void> {
  if (!process.env.GEMINI_API_KEY) {
    logger.error('GEMINI_API_KEY is not set — skipping. Set it to run this smoke test.');
    process.exitCode = 1;
    return;
  }

  const provider = createGeminiProviderFromEnv();

  const result = await provider.complete({
    systemPrompt: 'Respond with exactly one JSON object: {"ok": true}. No prose, no markdown fences.',
    userPrompt: 'Confirm you are reachable.',
  });

  logger.info(`Gemini provider raw response: ${result.raw}`);

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.raw);
  } catch {
    logger.error('Response was not valid JSON — the model did not follow the requested format this time.');
    process.exitCode = 1;
    return;
  }

  logger.info(`Parsed JSON: ${JSON.stringify(parsed)}`);
  logger.info('Smoke test passed: GeminiLlmProvider completed a real round trip.');
}

main().catch((error) => {
  logger.error('Gemini smoke test failed', error);
  process.exitCode = 1;
});
