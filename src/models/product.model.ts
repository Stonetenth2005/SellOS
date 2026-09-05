import { Schema, model, Document, Types } from 'mongoose';
import { integerMinorUnitsValidator } from './shared/monetary';

export interface ProductAttrs {
  merchantId: Types.ObjectId;
  sku?: string;
  name: string;
  description: string;
  category: string;
  attributes: Record<string, unknown>;
  price: number;
  cost: number;
  inventory: {
    quantity: number;
    trackInventory: boolean;
    lowStockThreshold?: number;
  };
  isActive: boolean;
  complementaryProducts: Types.ObjectId[];
  substituteProducts: Types.ObjectId[];
}

export interface ProductDocument extends ProductAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const productSchema = new Schema<ProductDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    sku: { type: String },
    name: { type: String, required: true },
    description: { type: String, required: true },
    category: { type: String, required: true },
    attributes: { type: Schema.Types.Mixed, default: {} },
    price: { type: Number, required: true, min: 0, validate: integerMinorUnitsValidator },
    cost: { type: Number, required: true, min: 0, validate: integerMinorUnitsValidator },
    inventory: {
      quantity: { type: Number, required: true, min: 0 },
      trackInventory: { type: Boolean, required: true },
      lowStockThreshold: { type: Number, min: 0 },
    },
    isActive: { type: Boolean, required: true },
    complementaryProducts: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    substituteProducts: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
  },
  { timestamps: true },
);

productSchema.index({ merchantId: 1, isActive: 1 });
productSchema.index({ merchantId: 1, category: 1 });
productSchema.index({ merchantId: 1, sku: 1 }, { unique: true, sparse: true });
productSchema.index({ name: 'text', description: 'text' });

export const Product = model<ProductDocument>('Product', productSchema);
