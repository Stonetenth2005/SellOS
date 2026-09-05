import { Schema, model, Document, Types } from 'mongoose';
import { STRATEGIES, Strategy, OFFER_STATUSES, OfferStatus } from './shared/enums';
import { lineItemSchema, LineItemAttrs } from './shared/line-item.schema';
import { integerMinorUnitsValidator } from './shared/monetary';

export interface OfferAttrs {
  merchantId: Types.ObjectId;
  customerId?: Types.ObjectId;
  policyId: Types.ObjectId;
  strategy: Strategy;
  lineItems: LineItemAttrs[];
  originalAmount: number;
  discountAmount: number;
  finalAmount: number;
  expectedMarginAmount: number;
  expectedMarginPercent: number;
  explanation: string;
  policyValidation?: {
    passed: boolean;
    violations: string[];
    checkedAt: Date;
  };
  status: OfferStatus;
  expiresAt?: Date;
}

export interface OfferDocument extends OfferAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const offerSchema = new Schema<OfferDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer' },
    policyId: { type: Schema.Types.ObjectId, ref: 'MerchantPolicy', required: true },
    strategy: { type: String, required: true, enum: STRATEGIES },
    lineItems: { type: [lineItemSchema], required: true },
    originalAmount: { type: Number, required: true, min: 0, validate: integerMinorUnitsValidator },
    discountAmount: { type: Number, required: true, min: 0, validate: integerMinorUnitsValidator },
    finalAmount: { type: Number, required: true, min: 0, validate: integerMinorUnitsValidator },
    // No min/max here: a negative expected margin is a legitimate loss-making-offer
    // signal the future policy layer must be able to detect (see docs/data-model.md §2.2).
    // Still an integer minor-currency-unit amount, so the integer validator still applies.
    expectedMarginAmount: { type: Number, required: true, validate: integerMinorUnitsValidator },
    expectedMarginPercent: { type: Number, required: true },
    explanation: { type: String, required: true },
    policyValidation: {
      _id: false,
      required: false,
      type: {
        passed: { type: Boolean, required: true },
        violations: { type: [String], required: true, default: [] },
        checkedAt: { type: Date, required: true },
      },
    },
    status: { type: String, required: true, enum: OFFER_STATUSES, default: 'DRAFT' },
    expiresAt: { type: Date },
  },
  { timestamps: true },
);

offerSchema.index({ merchantId: 1, createdAt: -1 });
offerSchema.index({ merchantId: 1, status: 1 });
offerSchema.index({ customerId: 1, createdAt: -1 });

export const Offer = model<OfferDocument>('Offer', offerSchema);
