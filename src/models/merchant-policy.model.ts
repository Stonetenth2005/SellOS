import { Schema, model, Document, Types } from 'mongoose';
import { STRATEGIES, Strategy } from './shared/enums';
import { integerMinorUnitsValidator } from './shared/monetary';

export interface MerchantPolicyAttrs {
  merchantId: Types.ObjectId;
  maxDiscountPercentage: number;
  minMarginPercentage: number;
  maxBundleSize: number;
  maxOfferAmount: number;
  maxTransactionValue: number;
  allowedStrategies: Strategy[];
  requiresCustomerApproval: boolean;
  isActive: boolean;
}

export interface MerchantPolicyDocument extends MerchantPolicyAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const merchantPolicySchema = new Schema<MerchantPolicyDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    maxDiscountPercentage: { type: Number, required: true, min: 0, max: 100 },
    minMarginPercentage: { type: Number, required: true, min: 0, max: 100 },
    maxBundleSize: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isInteger, message: 'maxBundleSize must be an integer' },
    },
    maxOfferAmount: { type: Number, required: true, min: 0, validate: integerMinorUnitsValidator },
    maxTransactionValue: { type: Number, required: true, min: 0, validate: integerMinorUnitsValidator },
    allowedStrategies: [{ type: String, enum: STRATEGIES, required: true }],
    requiresCustomerApproval: { type: Boolean, required: true },
    isActive: { type: Boolean, required: true },
  },
  { timestamps: true },
);

merchantPolicySchema.index(
  { merchantId: 1, isActive: 1 },
  { unique: true, partialFilterExpression: { isActive: true } },
);

export const MerchantPolicy = model<MerchantPolicyDocument>('MerchantPolicy', merchantPolicySchema);
