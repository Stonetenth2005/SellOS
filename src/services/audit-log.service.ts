import { Types } from 'mongoose';
import { AuditEvent } from '../models/audit-event.model';
import { AuditEventType, ActorType } from '../models/shared/enums';

export interface RecordAuditEventParams {
  merchantId: Types.ObjectId;
  eventType: AuditEventType;
  actor: { type: ActorType; id?: string };
  summary: string;
  orderId?: Types.ObjectId;
  offerId?: Types.ObjectId;
  customerId?: Types.ObjectId;
  decision?: string;
  reason?: string;
  policyResult?: { passed?: boolean; violations?: string[] };
  metadata?: Record<string, unknown>;
}

/**
 * The one write path for AuditEvent (docs/decision-contract.md §26) — a
 * merchant-scoped activity log, previously modeled but never written to.
 * Deliberately called only from pre-payment stages (natural-language
 * negotiation, offer acceptance) — never from payment-authorization/
 * agent-payment/webhook code, which this stage does not touch.
 */
export async function recordAuditEvent(params: RecordAuditEventParams): Promise<void> {
  await AuditEvent.create({
    merchantId: params.merchantId,
    orderId: params.orderId,
    offerId: params.offerId,
    customerId: params.customerId,
    eventType: params.eventType,
    actor: params.actor,
    summary: params.summary,
    decision: params.decision,
    reason: params.reason,
    policyResult: params.policyResult,
    metadata: params.metadata ?? {},
  });
}
