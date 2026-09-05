import { Schema, model, Document, Types } from 'mongoose';
import { ORDER_STATUSES, OrderStatus, PAYMENT_STATUSES, PaymentStatus } from './shared/enums';
import { lineItemSchema, LineItemAttrs } from './shared/line-item.schema';
import { integerMinorUnitsValidator } from './shared/monetary';

export interface OrderAttrs {
  merchantId: Types.ObjectId;
  customerId: Types.ObjectId;
  offerId: Types.ObjectId;
  lineItems: LineItemAttrs[];
  amount: number;
  currency: string;
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  razorpay?: {
    orderId?: string;
    paymentId?: string;
  };
}

export interface OrderDocument extends OrderAttrs, Document {
  createdAt: Date;
  updatedAt: Date;
}

const orderSchema = new Schema<OrderDocument>(
  {
    merchantId: { type: Schema.Types.ObjectId, ref: 'Merchant', required: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    offerId: { type: Schema.Types.ObjectId, ref: 'Offer', required: true, unique: true },
    lineItems: { type: [lineItemSchema], required: true },
    amount: { type: Number, required: true, min: 0, validate: integerMinorUnitsValidator },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    orderStatus: { type: String, required: true, enum: ORDER_STATUSES, default: 'CREATED' },
    paymentStatus: { type: String, required: true, enum: PAYMENT_STATUSES, default: 'PENDING' },
    razorpay: {
      _id: false,
      orderId: { type: String },
      paymentId: { type: String },
    },
  },
  { timestamps: true },
);

orderSchema.index({ merchantId: 1, createdAt: -1 });
orderSchema.index({ merchantId: 1, orderStatus: 1 });
orderSchema.index({ merchantId: 1, paymentStatus: 1 });
orderSchema.index({ customerId: 1, createdAt: -1 });
orderSchema.index({ 'razorpay.orderId': 1 }, { unique: true, sparse: true });
orderSchema.index({ 'razorpay.paymentId': 1 }, { unique: true, sparse: true });

export const Order = model<OrderDocument>('Order', orderSchema);
