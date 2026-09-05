import { env } from '../config';
import { OrderDocument } from '../models/order.model';
import { PaymentAuthorizationDocument } from '../models/payment-authorization.model';
import { PaymentRail, PaymentRailResult } from '../types/payment-rail.types';
import { createRazorpayOrderForOrder } from './razorpay-order.service';
import { RazorpayOrderProvider } from './razorpay-order-provider.service';

/**
 * Today's PaymentRail: wraps the EXISTING, unchanged
 * createRazorpayOrderForOrder() — the same function the human Checkout path
 * (razorpay-order.controller.ts) calls. This is a deliberate, thin adapter:
 * all idempotency/race protection lives exactly once, in
 * razorpay-order.service.ts, and is never duplicated here. Completing the
 * payment still requires the Razorpay Checkout modal — see
 * docs/decision-contract.md's agentic payment section for why this is
 * labeled "execution rail: Razorpay Checkout (demo)", not autonomous money
 * movement.
 */
export class RazorpayCheckoutPaymentRail implements PaymentRail {
  constructor(private readonly provider: RazorpayOrderProvider) {}

  async createPayment(order: OrderDocument, _authorization: PaymentAuthorizationDocument): Promise<PaymentRailResult> {
    const result = await createRazorpayOrderForOrder(
      { orderId: order._id, merchantId: order.merchantId },
      this.provider,
    );

    return {
      razorpayOrderId: result.razorpayOrderId,
      amount: result.amount,
      currency: result.currency,
      keyId: env.razorpayKeyId,
    };
  }
}
