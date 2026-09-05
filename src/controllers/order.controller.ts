import { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';
import { resolveDemoMerchantId } from './decision.controller';
import { getOrderForMerchant } from '../services/order-lookup.service';
import { OrderLookupError } from '../services/order-lookup.errors';
import { OrderDocument } from '../models/order.model';
import { ApiErrorResponse, ApiSuccessResponse } from '../types';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

function serializeOrderStatus(order: OrderDocument) {
  return {
    id: order._id.toString(),
    orderStatus: order.orderStatus,
    paymentStatus: order.paymentStatus,
    amount: order.amount,
    currency: order.currency,
    razorpayOrderId: order.razorpay?.orderId,
  };
}

type OrderStatusResponse = Response<ApiSuccessResponse<ReturnType<typeof serializeOrderStatus>> | ApiErrorResponse>;

export interface OrderControllerDeps {
  resolveMerchantId?: () => Types.ObjectId;
}

/**
 * Tiny, read-only, merchant-scoped Order status endpoint — added so the
 * barebones demo checkout page (public/demo.html) can poll for confirmation
 * after Razorpay Checkout, since the real confirmation only ever comes from
 * the existing webhook flow, never a client-side Checkout callback. Same
 * merchant-derivation/error-mapping conventions as every other controller.
 */
export function createGetOrderController(
  deps: OrderControllerDeps = {},
): (req: Request, res: OrderStatusResponse, next: NextFunction) => Promise<void> {
  const resolveMerchantId = deps.resolveMerchantId ?? resolveDemoMerchantId;

  return async function getOrder(req: Request, res: OrderStatusResponse, next: NextFunction): Promise<void> {
    const orderIdRaw = req.params.orderId;
    if (typeof orderIdRaw !== 'string' || !OBJECT_ID_PATTERN.test(orderIdRaw)) {
      res.status(400).json({ success: false, message: 'orderId must be a valid id.' });
      return;
    }

    try {
      const merchantId = resolveMerchantId();
      const order = await getOrderForMerchant({ orderId: new Types.ObjectId(orderIdRaw), merchantId });
      res.status(200).json({ success: true, data: serializeOrderStatus(order) });
    } catch (err) {
      if (err instanceof OrderLookupError) {
        res.status(err.statusCode).json({ success: false, message: err.message });
        return;
      }
      next(err);
    }
  };
}
