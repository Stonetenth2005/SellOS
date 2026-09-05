import Razorpay from 'razorpay';
import { env } from '../config';

export interface RazorpayCreateOrderRequest {
  /** Integer minor currency units — never recalculated here, only forwarded. */
  amount: number;
  currency: string;
  /** SellOS's own Business Order id, so the Razorpay order can be traced back without a separate mapping table. */
  receipt: string;
}

export interface RazorpayCreateOrderResult {
  id: string;
  amount: number;
  currency: string;
  status: string;
}

export interface RazorpayOrderProvider {
  createOrder(request: RazorpayCreateOrderRequest): Promise<RazorpayCreateOrderResult>;
}

/**
 * The ONLY shape RazorpaySdkOrderProvider depends on — deliberately not the
 * full `Razorpay` SDK class (which exposes accounts/customers/refunds/etc.
 * entirely unrelated to order creation). Mirrors
 * gemini-llm-provider.service.ts's GeminiGenerateContentClient isolation
 * pattern: a real `Razorpay` instance satisfies this structurally, so
 * `createRazorpayOrderProviderFromEnv` passes it straight through, while
 * tests inject a plain fake with no SDK/network involved.
 */
export interface RazorpayOrdersClient {
  orders: {
    create(params: { amount: number | string; currency: string; receipt?: string }): Promise<{
      id: string;
      amount: number | string;
      currency: string;
      status: string;
    }>;
  };
}

/**
 * The one and only place the `razorpay` SDK is imported in this codebase.
 * Implements RazorpayOrderProvider — nothing outside this file ever sees a
 * Razorpay-SDK-specific type; `createOrder()` returns only
 * `{id, amount, currency, status}`, discarding every other field a real
 * order response carries (amount_paid, amount_due, attempts, notes, etc.).
 * Does no amount/currency calculation of any kind — both are forwarded
 * exactly as given by razorpay-order.service.ts, which sources them from the
 * persisted Business Order, never from live Product/Offer data.
 */
export class RazorpaySdkOrderProvider implements RazorpayOrderProvider {
  constructor(private readonly client: RazorpayOrdersClient) {}

  async createOrder(request: RazorpayCreateOrderRequest): Promise<RazorpayCreateOrderResult> {
    const order = await this.client.orders.create({
      amount: request.amount,
      currency: request.currency,
      receipt: request.receipt,
    });

    return {
      id: order.id,
      amount: typeof order.amount === 'string' ? Number(order.amount) : order.amount,
      currency: order.currency,
      status: order.status,
    };
  }
}

/**
 * Wires a real `Razorpay` SDK client to `RazorpaySdkOrderProvider`, reading
 * credentials exclusively from `env.razorpayKeyId`/`env.razorpayKeySecret`
 * (src/config/env.config.ts) — never hardcoded, never read from
 * `process.env` directly here. Throws only when actually called, never at
 * module load — most of the app, and the entire automated test suite, never
 * call this and so never require real Razorpay credentials.
 */
export function createRazorpayOrderProviderFromEnv(): RazorpayOrderProvider {
  if (!env.razorpayKeyId || !env.razorpayKeySecret) {
    throw new Error(
      'Missing required environment variables: RAZORPAY_KEY_ID/RAZORPAY_KEY_SECRET (required to construct RazorpaySdkOrderProvider).',
    );
  }

  const client = new Razorpay({ key_id: env.razorpayKeyId, key_secret: env.razorpayKeySecret });
  return new RazorpaySdkOrderProvider(client);
}
