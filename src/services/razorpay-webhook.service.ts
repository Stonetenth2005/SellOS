import { confirmOrderPaid } from './order.service';
import { extractFailureDiagnostics, mapRazorpayPaymentEntity, upsertPaymentFromWebhook } from './payment.service';
import { WebhookProcessingError } from './webhook.errors';
import { RazorpayOrderEntity, RazorpayWebhookBody } from '../types/razorpay-webhook.types';

export interface WebhookProcessingResult {
  event: string;
  processed: boolean;
}

/**
 * Entry point for the webhook controller. Signature verification has already
 * happened by this point (see razorpay-webhook.middleware.ts) — this only
 * parses/validates the payload and dispatches to the Payment/Order services.
 * Unsupported-but-validly-signed events are acknowledged, not processed.
 */
export async function processRazorpayWebhookEvent(rawBody: Buffer | string): Promise<WebhookProcessingResult> {
  const body = parseWebhookBody(rawBody);

  switch (body.event) {
    case 'payment.authorized':
      await handlePaymentAuthorized(body);
      return { event: body.event, processed: true };
    case 'payment.captured':
      await handlePaymentCaptured(body);
      return { event: body.event, processed: true };
    case 'payment.failed':
      await handlePaymentFailed(body);
      return { event: body.event, processed: true };
    case 'order.paid':
      await handleOrderPaid(body);
      return { event: body.event, processed: true };
    default:
      return { event: body.event, processed: false };
  }
}

function parseWebhookBody(rawBody: Buffer | string): RazorpayWebhookBody {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new WebhookProcessingError('Malformed Razorpay webhook payload: invalid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || typeof (parsed as { event?: unknown }).event !== 'string') {
    throw new WebhookProcessingError('Malformed Razorpay webhook payload: missing event type');
  }
  return parsed as RazorpayWebhookBody;
}

// The payment entity carries no dedicated "captured at" timestamp — Razorpay's
// documented payload only has `created_at` (attempt creation time) on the
// entity and the webhook envelope's own `created_at` (when Razorpay fired the
// event). For a capture-implying event the envelope timestamp is the closest
// available proxy, so that's what we use.
function webhookFiredAt(body: RazorpayWebhookBody): Date | undefined {
  return typeof body.created_at === 'number' ? new Date(body.created_at * 1000) : undefined;
}

async function handlePaymentAuthorized(body: RazorpayWebhookBody): Promise<void> {
  const mapped = mapRazorpayPaymentEntity(body.payload?.payment?.entity);
  await upsertPaymentFromWebhook({ ...mapped, status: 'AUTHORIZED' });
}

async function handlePaymentCaptured(body: RazorpayWebhookBody): Promise<void> {
  const mapped = mapRazorpayPaymentEntity(body.payload?.payment?.entity);
  await upsertPaymentFromWebhook({ ...mapped, status: 'CAPTURED', capturedAt: webhookFiredAt(body) });
}

async function handlePaymentFailed(body: RazorpayWebhookBody): Promise<void> {
  const mapped = mapRazorpayPaymentEntity(body.payload?.payment?.entity);
  const failure = extractFailureDiagnostics(body.payload?.payment?.entity);
  await upsertPaymentFromWebhook({ ...mapped, status: 'FAILED', failure });
}

function validateOrderEntity(entity: unknown): RazorpayOrderEntity {
  if (typeof entity !== 'object' || entity === null) {
    throw new WebhookProcessingError('Malformed order.paid payload: missing order entity');
  }
  const e = entity as Partial<RazorpayOrderEntity>;
  if (typeof e.id !== 'string' || e.id.length === 0) {
    throw new WebhookProcessingError('Malformed order.paid payload: missing order id');
  }
  return e as RazorpayOrderEntity;
}

async function handleOrderPaid(body: RazorpayWebhookBody): Promise<void> {
  const orderEntity = validateOrderEntity(body.payload?.order?.entity);

  // Validate everything up front — including the optional payment entity —
  // before any mutation, so a malformed payload never leaves a half-applied
  // Order confirmation behind.
  const paymentEntityRaw = body.payload?.payment?.entity;
  const mappedPayment = paymentEntityRaw ? mapRazorpayPaymentEntity(paymentEntityRaw) : undefined;

  const { alreadyConfirmed } = await confirmOrderPaid({
    razorpayOrderId: orderEntity.id,
    razorpayPaymentId: mappedPayment?.razorpayPaymentId,
  });

  if (alreadyConfirmed || !mappedPayment) {
    return;
  }

  // order.paid is the sole authority for Order confirmation, but it also
  // carries the winning payment's own entity — use it to keep the Payment
  // record consistent even if payment.captured for the same attempt never
  // arrives (or arrives later).
  await upsertPaymentFromWebhook({
    ...mappedPayment,
    status: 'CAPTURED',
    capturedAt: webhookFiredAt(body),
  });
}
