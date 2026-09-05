import { Order } from '../models/order.model';
import { Payment, PaymentAttrs, PaymentDocument } from '../models/payment.model';
import { PaymentMethod, PaymentStatus } from '../models/shared/enums';
import { RazorpayPaymentEntity } from '../types/razorpay-webhook.types';
import { WebhookProcessingError } from './webhook.errors';

const RAZORPAY_METHOD_TO_PAYMENT_METHOD: Record<string, PaymentMethod> = {
  card: 'CARD',
  netbanking: 'NETBANKING',
  wallet: 'WALLET',
  upi: 'UPI',
  emi: 'EMI',
};

export interface MappedRazorpayPayment {
  razorpayPaymentId: string;
  razorpayOrderId: string;
  amount: number;
  currency: string;
  method: PaymentMethod;
}

/**
 * Validates and maps the fields SellOS needs off a Razorpay payment entity.
 * Throws WebhookProcessingError on anything missing/malformed so callers can
 * reject the webhook before performing any write.
 */
export function mapRazorpayPaymentEntity(entity: unknown): MappedRazorpayPayment {
  if (typeof entity !== 'object' || entity === null) {
    throw new WebhookProcessingError('Malformed Razorpay payment payload: missing payment entity');
  }
  const e = entity as Partial<RazorpayPaymentEntity>;

  if (typeof e.id !== 'string' || e.id.length === 0) {
    throw new WebhookProcessingError('Malformed Razorpay payment payload: missing payment id');
  }
  if (typeof e.order_id !== 'string' || e.order_id.length === 0) {
    throw new WebhookProcessingError('Malformed Razorpay payment payload: missing order_id');
  }
  if (typeof e.amount !== 'number' || !Number.isInteger(e.amount)) {
    throw new WebhookProcessingError('Malformed Razorpay payment payload: amount must be an integer');
  }
  if (typeof e.currency !== 'string' || !/^[A-Z]{3}$/.test(e.currency)) {
    throw new WebhookProcessingError('Malformed Razorpay payment payload: invalid currency');
  }
  const method =
    typeof e.method === 'string' ? RAZORPAY_METHOD_TO_PAYMENT_METHOD[e.method.toLowerCase()] : undefined;
  if (!method) {
    throw new WebhookProcessingError(`Malformed Razorpay payment payload: unsupported method "${String(e.method)}"`);
  }

  return {
    razorpayPaymentId: e.id,
    razorpayOrderId: e.order_id,
    amount: e.amount,
    currency: e.currency,
    method,
  };
}

/** Selects only the failure diagnostics SellOS persists — never the full payload. */
export function extractFailureDiagnostics(entity: unknown): PaymentAttrs['failure'] | undefined {
  if (typeof entity !== 'object' || entity === null) {
    return undefined;
  }
  const e = entity as Partial<RazorpayPaymentEntity>;
  const failure: NonNullable<PaymentAttrs['failure']> = {};
  if (typeof e.error_code === 'string') failure.code = e.error_code;
  if (typeof e.error_description === 'string') failure.description = e.error_description;
  if (typeof e.error_source === 'string') failure.source = e.error_source;
  if (typeof e.error_step === 'string') failure.step = e.error_step;
  if (typeof e.error_reason === 'string') failure.reason = e.error_reason;

  return Object.keys(failure).length > 0 ? failure : undefined;
}

export interface UpsertPaymentParams extends MappedRazorpayPayment {
  status: PaymentStatus;
  capturedAt?: Date;
  failure?: PaymentAttrs['failure'];
}

/**
 * Idempotent create-or-update keyed on the unique razorpayPaymentId — Razorpay
 * retries of the same webhook (or order.paid/payment.captured both describing
 * the same attempt) converge on one Payment document, never a duplicate.
 */
export async function upsertPaymentFromWebhook(params: UpsertPaymentParams): Promise<PaymentDocument> {
  const order = await Order.findOne({ 'razorpay.orderId': params.razorpayOrderId }).select('_id merchantId');
  if (!order) {
    throw new WebhookProcessingError(`No matching Order found for Razorpay order ${params.razorpayOrderId}`, 404);
  }

  const setFields: Partial<PaymentAttrs> = {
    merchantId: order.merchantId,
    orderId: order._id,
    razorpayOrderId: params.razorpayOrderId,
    amount: params.amount,
    currency: params.currency,
    method: params.method,
    status: params.status,
  };
  if (params.capturedAt) {
    setFields.capturedAt = params.capturedAt;
  }
  if (params.failure) {
    setFields.failure = params.failure;
  }

  const update: Record<string, unknown> = { $set: setFields };
  if (!params.failure) {
    update.$unset = { failure: 1 };
  }

  const updated = await Payment.findOneAndUpdate({ razorpayPaymentId: params.razorpayPaymentId }, update, {
    upsert: true,
    new: true,
    runValidators: true,
  });

  return updated as PaymentDocument;
}
