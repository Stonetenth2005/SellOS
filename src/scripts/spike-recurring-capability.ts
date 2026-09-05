/**
 * Go/no-go spike: does this Razorpay TEST account actually support creating
 * a recurring-payment authorization (the "token" object on Orders.create)?
 * NOT part of the automated test suite, not a permanent smoke test — this
 * file exists only to answer that one question before committing to the
 * agent-pay design. Makes two real, non-destructive Test-mode API calls
 * (Customer create + Order-with-token create for 'card' and 'upi'); neither
 * call captures a payment or requires a human, so nothing here can charge
 * anything or leave a payable order behind.
 *
 * Run explicitly, with real RAZORPAY TEST MODE keys already set in the
 * environment:
 *   npx tsx src/scripts/spike-recurring-capability.ts
 */
import Razorpay from 'razorpay';
import { env } from '../config';
import { logger } from '../utils/logger';

interface RazorpayApiError {
  statusCode?: number;
  error?: { code?: string; description?: string; reason?: string; field?: string };
}

function describeError(err: unknown): string {
  const e = err as RazorpayApiError;
  if (e && typeof e === 'object' && e.error) {
    return `[${e.statusCode ?? '?'}] ${e.error.code ?? 'UNKNOWN_CODE'}: ${e.error.description ?? 'no description'}${e.error.reason ? ` (reason: ${e.error.reason})` : ''}`;
  }
  return String(err);
}

async function tryAuthorizationOrder(
  client: Razorpay,
  customerId: string,
  method: 'card' | 'upi',
): Promise<{ ok: true; orderId: string } | { ok: false; reason: string }> {
  const oneYearFromNow = Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- spike script, SDK's own authorization-order typing is exercised directly
    const order = await (client.orders.create as any)({
      amount: 100,
      currency: 'INR',
      customer_id: customerId,
      method,
      token: {
        max_amount: 100000,
        expire_at: oneYearFromNow,
        frequency: 'as_presented',
      },
    });
    return { ok: true, orderId: order.id };
  } catch (err) {
    return { ok: false, reason: describeError(err) };
  }
}

async function main(): Promise<void> {
  if (!env.razorpayKeyId || !env.razorpayKeySecret) {
    logger.error('RAZORPAY_KEY_ID/RAZORPAY_KEY_SECRET are not set — cannot run the capability spike.');
    process.exitCode = 1;
    return;
  }

  const client = new Razorpay({ key_id: env.razorpayKeyId, key_secret: env.razorpayKeySecret });

  logger.info('Creating a spike Razorpay Customer...');
  const customer = await client.customers.create({
    name: 'SellOS Spike Customer',
    email: `sellos-spike-${Date.now()}@example.com`,
    contact: '9999999999',
    fail_existing: 0,
  });
  logger.info(`Customer created: ${customer.id}`);

  logger.info('Attempting card-recurring authorization order (method=card, token={...})...');
  const cardResult = await tryAuthorizationOrder(client, customer.id, 'card');
  if (cardResult.ok) {
    logger.info(`CARD recurring: ACCEPTED — order ${cardResult.orderId} created with a recurring token request.`);
  } else {
    logger.error(`CARD recurring: REJECTED — ${cardResult.reason}`);
  }

  logger.info('Attempting UPI-recurring authorization order (method=upi, token={...})...');
  const upiResult = await tryAuthorizationOrder(client, customer.id, 'upi');
  if (upiResult.ok) {
    logger.info(`UPI recurring: ACCEPTED — order ${upiResult.orderId} created with a recurring token request.`);
  } else {
    logger.error(`UPI recurring: REJECTED — ${upiResult.reason}`);
  }

  logger.info('--- Verdict ---');
  logger.info(`card: ${cardResult.ok ? 'GO' : 'NO-GO'}`);
  logger.info(`upi:  ${upiResult.ok ? 'GO' : 'NO-GO'}`);
}

main().catch((error) => {
  logger.error('Recurring-capability spike failed', error);
  process.exitCode = 1;
});
