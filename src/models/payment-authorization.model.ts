import { Schema, model, Document, Types } from 'mongoose';
import { PAYMENT_AUTHORIZATION_STATUSES, PaymentAuthorizationStatus } from './shared/enums';
import { integerMinorUnitsValidator } from './shared/monetary';

/**
 * A spending CONSTRAINT the buyer has authorized an agent to act within — NOT
 * a payment credential. No card, token, mandate, or CVV of any kind is ever
 * stored here; `signature` only binds the constraint fields below against
 * tampering (see payment-authorization-signing.service.ts). This is an
 * AP2-inspired internal authorization layer, not AP2 protocol compliance —
 * see docs/decision-contract.md.
 */
export interface PaymentAuthorizationAttrs {
  merchantId: Types.ObjectId;
  /**
   * The authoritative, cross-merchant shopper identity — matches
   * Customer.customerRef. This, not `customerId`, is what
   * assertAuthorizationSatisfiesOrder binds against: a single shopper has one
   * merchant-scoped Customer document per merchant they've transacted with
   * (Customer.{merchantId,customerRef} is unique), so a raw Customer._id
   * equality check can never work once discovery spans multiple merchants.
   */
  customerRef: string;
  /** Informational only (which Customer record this was issued through) — never used in any security check. */
  customerId?: Types.ObjectId;
  authorizationId: string;
  agentId: string;
  allowedMerchantIds: Types.ObjectId[];
  maxAmount: number;
  currency: string;
  expiresAt: Date;
  status: PaymentAuthorizationStatus;
  signature: string;
}

export interface PaymentAuthorizationDocument extends PaymentAuthorizationAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

function nonEmptyArray(value: unknown[]): boolean {
  return Array.isArray(value) && value.length > 0;
}

const paymentAuthorizationSchema = new Schema<PaymentAuthorizationDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    customerRef: { type: String, required: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: false },
    authorizationId: { type: String, required: true },
    agentId: { type: String, required: true },
    allowedMerchantIds: {
      type: [{ type: Schema.Types.ObjectId, ref: 'Merchant' }],
      required: true,
      validate: { validator: nonEmptyArray, message: 'allowedMerchantIds must contain at least one merchant' },
    },
    maxAmount: { type: Number, required: true, min: 0, validate: integerMinorUnitsValidator },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    expiresAt: { type: Date, required: true },
    status: { type: String, required: true, enum: PAYMENT_AUTHORIZATION_STATUSES, default: 'ACTIVE' },
    signature: { type: String, required: true },
  },
  { timestamps: true },
);

paymentAuthorizationSchema.index({ authorizationId: 1 }, { unique: true });
paymentAuthorizationSchema.index({ customerRef: 1, status: 1 });

export const PaymentAuthorization = model<PaymentAuthorizationDocument>(
  'PaymentAuthorization',
  paymentAuthorizationSchema,
);
