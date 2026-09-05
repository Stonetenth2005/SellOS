import { Types } from 'mongoose';
import { Order, OrderDocument } from '../models/order.model';
import { OrderLookupError } from './order-lookup.errors';

export interface GetOrderParams {
  orderId: Types.ObjectId;
  /** Trusted, server-derived (e.g. DEMO_MERCHANT_ID) — never accept this from a client request. */
  merchantId: Types.ObjectId;
}

/**
 * A read-only, merchant-scoped Order lookup — added for the demo checkout
 * page (public/demo.html) to poll for confirmation after Razorpay Checkout,
 * since the real confirmation only ever comes from the existing webhook
 * flow, never the client-side Checkout callback. Duplicates no business
 * logic — this is the same tenant-isolation pattern (a foreign merchant's
 * Order is indistinguishable from a nonexistent one) already established by
 * offer-acceptance.service.ts / razorpay-order.service.ts.
 */
export async function getOrderForMerchant(params: GetOrderParams): Promise<OrderDocument> {
  const order = await Order.findOne({ _id: params.orderId, merchantId: params.merchantId });
  if (!order) {
    throw new OrderLookupError('ORDER_NOT_FOUND', `Order ${params.orderId.toString()} was not found.`);
  }
  return order;
}
