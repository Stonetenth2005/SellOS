import { Schema, model, Document, Types } from 'mongoose';
import { AUDIT_EVENT_TYPES, AuditEventType, ACTOR_TYPES, ActorType } from './shared/enums';

export interface AuditEventAttrs {
  merchantId: Types.ObjectId;
  orderId?: Types.ObjectId;
  offerId?: Types.ObjectId;
  customerId?: Types.ObjectId;
  eventType: AuditEventType;
  actor: {
    type: ActorType;
    id?: string;
  };
  summary: string;
  decision?: string;
  reason?: string;
  policyResult?: {
    passed?: boolean;
    violations?: string[];
  };
  metadata: Record<string, unknown>;
}

export interface AuditEventDocument extends AuditEventAttrs, Document {
  createdAt: Date;
}

const auditEventSchema = new Schema<AuditEventDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order' },
    offerId: { type: Schema.Types.ObjectId, ref: 'Offer' },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer' },
    eventType: { type: String, required: true, enum: AUDIT_EVENT_TYPES },
    actor: {
      _id: false,
      type: { type: String, required: true, enum: ACTOR_TYPES },
      id: { type: String },
    },
    summary: { type: String, required: true },
    decision: { type: String },
    reason: { type: String },
    policyResult: {
      _id: false,
      required: false,
      type: {
        passed: { type: Boolean },
        violations: { type: [String] },
      },
    },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

auditEventSchema.index({ orderId: 1, createdAt: 1 });
auditEventSchema.index({ offerId: 1, createdAt: 1 });
auditEventSchema.index({ merchantId: 1, eventType: 1, createdAt: -1 });

export const AuditEvent = model<AuditEventDocument>('AuditEvent', auditEventSchema);
