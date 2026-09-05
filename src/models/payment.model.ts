import { Schema, model, Document, Types } from 'mongoose';
import { PAYMENT_STATUSES, PaymentStatus, PAYMENT_METHODS, PaymentMethod } from './shared/enums';
import { integerMinorUnitsValidator } from './shared/monetary';

export interface PaymentAttrs {
  merchantId: Types.ObjectId;
  orderId: Types.ObjectId;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  method: PaymentMethod;
  capturedAt?: Date;
  failure?: {
    code?: string;
    description?: string;
    source?: string;
    step?: string;
    reason?: string;
  };
}

export interface PaymentDocument extends PaymentAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<PaymentDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
    razorpayOrderId: { type: String, required: true },
    razorpayPaymentId: { type: String, required: true, unique: true },
    amount: { type: Number, required: true, min: 0, validate: integerMinorUnitsValidator },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    status: { type: String, required: true, enum: PAYMENT_STATUSES },
    method: { type: String, required: true, enum: PAYMENT_METHODS },
    capturedAt: { type: Date },
    failure: {
      _id: false,
      required: false,
      type: {
        code: { type: String },
        description: { type: String },
        source: { type: String },
        step: { type: String },
        reason: { type: String },
      },
    },
  },
  { timestamps: true },
);

paymentSchema.index({ orderId: 1, createdAt: -1 });
paymentSchema.index({ merchantId: 1, createdAt: -1 });
paymentSchema.index({ merchantId: 1, status: 1 });
paymentSchema.index({ razorpayOrderId: 1 });

export const Payment = model<PaymentDocument>('Payment', paymentSchema);
