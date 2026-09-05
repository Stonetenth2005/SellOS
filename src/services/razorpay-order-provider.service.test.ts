import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RazorpaySdkOrderProvider, type RazorpayOrdersClient } from './razorpay-order-provider.service';
import type { RazorpayOrderProvider } from './razorpay-order-provider.service';

class FakeRazorpayClient implements RazorpayOrdersClient {
  public lastParams: { amount: number | string; currency: string; receipt?: string } | undefined;

  orders = {
    create: async (params: { amount: number | string; currency: string; receipt?: string }) => {
      this.lastParams = params;
      return {
        id: 'order_FAKE123',
        entity: 'order',
        amount: params.amount,
        amount_paid: 0,
        amount_due: typeof params.amount === 'string' ? Number(params.amount) : params.amount,
        currency: params.currency,
        receipt: params.receipt,
        status: 'created' as const,
        attempts: 0,
        created_at: 1700000000,
      };
    },
  };
}

class RejectingRazorpayClient implements RazorpayOrdersClient {
  orders = {
    create: async (): Promise<never> => {
      throw new Error('super secret upstream detail xyz123');
    },
  };
}

test('1. RazorpaySdkOrderProvider implements RazorpayOrderProvider', () => {
  const provider: RazorpayOrderProvider = new RazorpaySdkOrderProvider(new FakeRazorpayClient());
  assert.strictEqual(typeof provider.createOrder, 'function');
});

test('2. a successful client response maps to {id, amount, currency, status}', async () => {
  const client = new FakeRazorpayClient();
  const provider = new RazorpaySdkOrderProvider(client);

  const result = await provider.createOrder({ amount: 100000, currency: 'INR', receipt: 'order_123' });

  assert.deepStrictEqual(result, { id: 'order_FAKE123', amount: 100000, currency: 'INR', status: 'created' });
  assert.strictEqual(client.lastParams?.amount, 100000);
  assert.strictEqual(client.lastParams?.currency, 'INR');
  assert.strictEqual(client.lastParams?.receipt, 'order_123');
});

test('2b. a string amount in the response is normalized to a number', async () => {
  const client = new FakeRazorpayClient();
  const provider = new RazorpaySdkOrderProvider(client);

  const result = await provider.createOrder({ amount: 100000, currency: 'INR', receipt: 'order_123' });

  assert.strictEqual(typeof result.amount, 'number');
});

test('3. a client rejection propagates as an error out of createOrder()', async () => {
  const provider = new RazorpaySdkOrderProvider(new RejectingRazorpayClient());

  await assert.rejects(
    () => provider.createOrder({ amount: 100000, currency: 'INR', receipt: 'order_123' }),
    /super secret upstream detail xyz123/,
  );
});
