/**
 * Manual smoke test for the real Razorpay order provider — NOT part of the
 * automated test suite (this file does not match `src/**\/*.test.ts`, so
 * `npm test` never picks it up, and it makes a real network call).
 *
 * Run explicitly, with real RAZORPAY TEST MODE keys set:
 *   RAZORPAY_KEY_ID=... RAZORPAY_KEY_SECRET=... npx tsx src/scripts/smoke-test-razorpay.ts
 * or (after `npm install`):
 *   npm run smoke:razorpay
 *
 * Only exercises the provider boundary itself (creates one real test-mode
 * Razorpay order) — it does not touch the Business Order/Offer/webhook
 * flow, which is already covered end-to-end with a fake provider by
 * src/services/purchase-flow.integration.test.ts. A full live purchase
 * loop (checkout -> real payment -> real webhook delivery) additionally
 * requires a reachable public webhook URL configured on the Razorpay
 * dashboard, which this script does not attempt to set up.
 */
import { createRazorpayOrderProviderFromEnv } from '../services/razorpay-order-provider.service';
import { logger } from '../utils/logger';

async function main(): Promise<void> {
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    logger.error('RAZORPAY_KEY_ID/RAZORPAY_KEY_SECRET are not set — skipping. Set TEST MODE keys to run this smoke test.');
    process.exitCode = 1;
    return;
  }

  const provider = createRazorpayOrderProviderFromEnv();

  const result = await provider.createOrder({
    amount: 100,
    currency: 'INR',
    receipt: `smoke_test_${Date.now()}`,
  });

  logger.info(`Razorpay order created: ${JSON.stringify(result)}`);

  if (result.status !== 'created' || typeof result.id !== 'string' || !result.id.startsWith('order_')) {
    logger.error('Response did not look like a valid Razorpay order.');
    process.exitCode = 1;
    return;
  }

  logger.info('Smoke test passed: RazorpaySdkOrderProvider completed a real round trip.');
}

main().catch((error) => {
  logger.error('Razorpay smoke test failed', error);
  process.exitCode = 1;
});
