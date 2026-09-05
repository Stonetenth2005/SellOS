import { Schema, model, Document, Types } from 'mongoose';

export interface CustomerAttrs {
  merchantId: Types.ObjectId;
  customerRef: string;
  displayName?: string;
  stats?: {
    totalOrders?: number;
    totalSpend?: number;
    firstOrderAt?: Date;
    lastOrderAt?: Date;
  };
}

export interface CustomerDocument extends CustomerAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const customerSchema = new Schema<CustomerDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    customerRef: { type: String, required: true },
    displayName: { type: String },
    stats: {
      _id: false,
      required: false,
      type: {
        totalOrders: { type: Number, min: 0 },
        totalSpend: { type: Number, min: 0 },
        firstOrderAt: { type: Date },
        lastOrderAt: { type: Date },
      },
    },
  },
  { timestamps: true },
);

customerSchema.index({ merchantId: 1, customerRef: 1 }, { unique: true });

export const Customer = model<CustomerDocument>('Customer', customerSchema);
