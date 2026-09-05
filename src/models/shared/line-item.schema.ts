import { Schema, Types } from 'mongoose';
import { integerMinorUnitsValidator } from './monetary';

export interface LineItemAttrs {
  productId: Types.ObjectId;
  name: string;
  quantity: number;
  unitPrice: number;
  unitCost: number;
}

export const lineItemSchema = new Schema<LineItemAttrs>(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    quantity: { type: Number, required: true, min: 0 },
    unitPrice: { type: Number, required: true, min: 0, validate: integerMinorUnitsValidator },
    unitCost: { type: Number, required: true, min: 0, validate: integerMinorUnitsValidator },
  },
  { _id: false },
);
