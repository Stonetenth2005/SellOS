import { Schema, model, Document } from 'mongoose';
import { BUSINESS_OBJECTIVES, BusinessObjective } from './shared/enums';

export interface MerchantAttrs {
  merchantCode: string;
  name: string;
  description?: string;
  currency: string;
  businessObjective: BusinessObjective;
  isActive: boolean;
}

export interface MerchantDocument extends MerchantAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const merchantSchema = new Schema<MerchantDocument>(
  {
    merchantCode: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    description: { type: String },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    businessObjective: { type: String, required: true, enum: BUSINESS_OBJECTIVES },
    isActive: { type: Boolean, required: true },
  },
  { timestamps: true },
);

export const Merchant = model<MerchantDocument>('Merchant', merchantSchema);
