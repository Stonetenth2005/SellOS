import { Order, OrderDocument } from '../models/order.model';
import { WebhookProcessingError } from './webhook.errors';

export interface ConfirmOrderPaidParams {
  razorpayOrderId: string;
  razorpayPaymentId?: string;
}

export interface ConfirmOrderPaidResult {
  order: OrderDocument;
  alreadyConfirmed: boolean;
}

/**
 * order.paid is the sole authority for confirming a business Order (see
 * docs/data-model.md §2.6). The transition only ever fires from CREATED, and
 * the read-and-branch below implements this state model:
 *
 *   CREATED             -> atomically confirm (this call did it)
 *   CONFIRMED/FULFILLED -> idempotent no-op (already confirmed by an earlier delivery)
 *   CANCELLED           -> processing error (state conflict, never revived)
 *   not found           -> processing error
 *
 * The findOneAndUpdate's `orderStatus: 'CREATED'` filter is what makes this
 * safe under concurrent duplicate deliveries: MongoDB applies updates to a
 * single document one at a time, so of two simultaneous order.paid calls for
 * the same Order, only the first one's filter still matches — the second
 * finds no document to update and falls through to the idempotent-duplicate
 * path below.
 */
export async function confirmOrderPaid(params: ConfirmOrderPaidParams): Promise<ConfirmOrderPaidResult> {
  const setFields: Record<string, unknown> = {
    orderStatus: 'CONFIRMED',
    paymentStatus: 'CAPTURED',
  };
  if (params.razorpayPaymentId) {
    setFields['razorpay.paymentId'] = params.razorpayPaymentId;
  }

  const confirmed = await Order.findOneAndUpdate(
    { 'razorpay.orderId': params.razorpayOrderId, orderStatus: 'CREATED' },
    { $set: setFields },
    { new: true },
  );

  if (confirmed) {
    return { order: confirmed, alreadyConfirmed: false };
  }

  const existing = await Order.findOne({ 'razorpay.orderId': params.razorpayOrderId });
  if (!existing) {
    throw new WebhookProcessingError(`No matching Order found for Razorpay order ${params.razorpayOrderId}`, 404);
  }
  if (existing.orderStatus === 'CANCELLED') {
    throw new WebhookProcessingError(
      `Order ${existing._id.toString()} is CANCELLED and cannot be confirmed as paid`,
      409,
    );
  }

  return { order: existing, alreadyConfirmed: true };
}
