import { Types } from 'mongoose';
import { Order } from '../models/order.model';
import { PaymentRail, PaymentRailResult } from '../types/payment-rail.types';
import { verifyAuthorizationForOrder } from './payment-authorization.service';
import { RazorpayOrderCreationError } from './razorpay-order.errors';

export interface InitiateAgentPaymentParams {
  orderId: Types.ObjectId;
  /** Trusted, server-derived (e.g. DEMO_MERCHANT_ID) — never accept this from a client request. */
  merchantId: Types.ObjectId;
}

export interface InitiateAgentPaymentResult extends PaymentRailResult {
  authorizationId: string;
}

/**
 * The agentic payment path's orchestrator — deterministic code only, no LLM
 * call anywhere in this function or anything it calls. Deliberately takes no
 * amount: every economic value comes from the persisted Order (itself frozen
 * from the Offer at acceptance, see offer-acceptance.service.ts) and the
 * persisted PaymentAuthorization — never from a request body. Reuses
 * RazorpayOrderCreationError's ORDER_NOT_FOUND/ORDER_NOT_PAYABLE reasons
 * rather than inventing a parallel set, since both mean exactly what they do
 * on the human Checkout path (razorpay-order.service.ts).
 *
 * Never mutates orderStatus/paymentStatus — the existing Razorpay webhook
 * (razorpay-webhook.service.ts) remains the sole authority that can move an
 * Order to CONFIRMED, identically to the human Checkout path.
 */
export async function initiateAgentPayment(
  params: InitiateAgentPaymentParams,
  rail: PaymentRail,
): Promise<InitiateAgentPaymentResult> {
  const { orderId, merchantId } = params;

  const order = await Order.findOne({ _id: orderId, merchantId });
  if (!order) {
    throw new RazorpayOrderCreationError('ORDER_NOT_FOUND', `Order ${orderId.toString()} was not found.`, 404);
  }

  if (order.orderStatus !== 'CREATED') {
    throw new RazorpayOrderCreationError(
      'ORDER_NOT_PAYABLE',
      `Order ${orderId.toString()} has status ${order.orderStatus} and cannot start a payment.`,
      409,
    );
  }

  const authorization = await verifyAuthorizationForOrder({ merchantId, order });

  const result = await rail.createPayment(order, authorization);

  return { ...result, authorizationId: authorization.authorizationId };
}
