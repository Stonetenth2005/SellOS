import { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';
import { env } from '../config';
import { resolveDemoMerchantId } from './decision.controller';
import { createRazorpayOrderForOrder } from '../services/razorpay-order.service';
import { RazorpayOrderCreationError } from '../services/razorpay-order.errors';
import { RazorpayOrderProvider, createRazorpayOrderProviderFromEnv } from '../services/razorpay-order-provider.service';
import { ApiErrorResponse, ApiSuccessResponse } from '../types';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

// --- Provider wiring (application boundary, constructed once) -------------

let cachedProvider: RazorpayOrderProvider | undefined;
function getDefaultRazorpayOrderProvider(): RazorpayOrderProvider {
  if (!cachedProvider) {
    cachedProvider = createRazorpayOrderProviderFromEnv();
  }
  return cachedProvider;
}

// --- Response shaping --------------------------------------------------------

interface InitiatePaymentResponseData {
  razorpayOrderId: string;
  amount: number;
  currency: string;
  /** Razorpay's PUBLIC key id — safe to expose to a checkout frontend (Razorpay's own convention). Never the key secret. */
  keyId: string | undefined;
}

type InitiatePaymentResponse = Response<ApiSuccessResponse<InitiatePaymentResponseData> | ApiErrorResponse>;

export interface RazorpayOrderControllerDeps {
  resolveMerchantId?: () => Types.ObjectId;
  getProvider?: () => RazorpayOrderProvider;
}

/**
 * request → validate orderId shape → resolve server-derived merchant →
 * createRazorpayOrderForOrder (unchanged business logic) → map result to
 * HTTP response. The request body carries no trusted commercial value —
 * nothing is read from it at all; amount/currency/merchant/order all come
 * exclusively from backend state (the persisted Order + server-derived
 * merchantId).
 */
export function createInitiatePaymentController(
  deps: RazorpayOrderControllerDeps = {},
): (req: Request, res: InitiatePaymentResponse, next: NextFunction) => Promise<void> {
  const resolveMerchantId = deps.resolveMerchantId ?? resolveDemoMerchantId;
  const getProvider = deps.getProvider ?? getDefaultRazorpayOrderProvider;

  return async function initiatePayment(req: Request, res: InitiatePaymentResponse, next: NextFunction): Promise<void> {
    const orderIdRaw = req.params.orderId;
    if (typeof orderIdRaw !== 'string' || !OBJECT_ID_PATTERN.test(orderIdRaw)) {
      res.status(400).json({ success: false, message: 'orderId must be a valid id.' });
      return;
    }

    try {
      const merchantId = resolveMerchantId();
      const result = await createRazorpayOrderForOrder(
        { orderId: new Types.ObjectId(orderIdRaw), merchantId },
        getProvider(),
      );

      res.status(result.alreadyCreated ? 200 : 201).json({
        success: true,
        data: {
          razorpayOrderId: result.razorpayOrderId,
          amount: result.amount,
          currency: result.currency,
          keyId: env.razorpayKeyId,
        },
      });
    } catch (err) {
      if (err instanceof RazorpayOrderCreationError) {
        res.status(err.statusCode).json({ success: false, message: err.message });
        return;
      }
      next(err);
    }
  };
}
