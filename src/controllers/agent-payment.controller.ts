import { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';
import { Order } from '../models/order.model';
import { initiateAgentPayment } from '../services/agent-payment.service';
import { RazorpayOrderCreationError } from '../services/razorpay-order.errors';
import { PaymentAuthorizationError } from '../services/payment-authorization.errors';
import { PaymentRail } from '../types/payment-rail.types';
import { RazorpayCheckoutPaymentRail } from '../services/razorpay-checkout-payment-rail.service';
import { RazorpayOrderProvider, createRazorpayOrderProviderFromEnv } from '../services/razorpay-order-provider.service';
import { ApiErrorResponse, ApiSuccessResponse } from '../types';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

// --- Provider/rail wiring (application boundary, constructed once) --------

let cachedProvider: RazorpayOrderProvider | undefined;
function getDefaultRazorpayOrderProvider(): RazorpayOrderProvider {
  if (!cachedProvider) {
    cachedProvider = createRazorpayOrderProviderFromEnv();
  }
  return cachedProvider;
}

let cachedRail: PaymentRail | undefined;
function getDefaultPaymentRail(): PaymentRail {
  if (!cachedRail) {
    cachedRail = new RazorpayCheckoutPaymentRail(getDefaultRazorpayOrderProvider());
  }
  return cachedRail;
}

// --- Response shaping --------------------------------------------------------

interface AgentPaymentResponseData {
  razorpayOrderId: string;
  amount: number;
  currency: string;
  /** Razorpay's PUBLIC key id — safe to expose to a checkout frontend. Never the key secret. */
  keyId: string | undefined;
  authorizationId: string;
}

type AgentPaymentResponse = Response<ApiSuccessResponse<AgentPaymentResponseData> | ApiErrorResponse>;

export interface AgentPaymentControllerDeps {
  getRail?: () => PaymentRail;
}

/**
 * request -> validate orderId shape -> resolve merchant FROM THE ORDER'S OWN
 * PERSISTED RECORD (never a caller-supplied/server-configured merchant —
 * merchant selection is a discovery outcome, see
 * docs/decision-contract.md's cross-merchant discovery section) ->
 * initiateAgentPayment (unchanged business logic: Order lookup, deterministic
 * authorization gate, PaymentRail) -> map result to HTTP response. The
 * request body carries no trusted commercial value — nothing is read from it
 * at all; amount/currency/merchant/customer/authorizationId all come
 * exclusively from backend state, mirroring razorpay-order.controller.ts's
 * human Checkout path exactly. That path (POST /orders/:orderId/payment)
 * remains completely separate and untouched.
 *
 * An unresolvable orderId is indistinguishable from any other lookup failure
 * (404) — there is no separate "wrong merchant" case to test for anymore,
 * since there is no merchant context independent of the Order itself for a
 * caller to get wrong.
 */
export function createAgentPaymentController(
  deps: AgentPaymentControllerDeps = {},
): (req: Request, res: AgentPaymentResponse, next: NextFunction) => Promise<void> {
  const getRail = deps.getRail ?? getDefaultPaymentRail;

  return async function agentPay(req: Request, res: AgentPaymentResponse, next: NextFunction): Promise<void> {
    const orderIdRaw = req.params.orderId;
    if (typeof orderIdRaw !== 'string' || !OBJECT_ID_PATTERN.test(orderIdRaw)) {
      res.status(400).json({ success: false, message: 'orderId must be a valid id.' });
      return;
    }

    try {
      const orderId = new Types.ObjectId(orderIdRaw);
      const order = await Order.findById(orderId).select('merchantId');
      if (!order) {
        res.status(404).json({ success: false, message: `Order ${orderIdRaw} was not found.` });
        return;
      }

      const result = await initiateAgentPayment({ orderId, merchantId: order.merchantId }, getRail());

      res.status(200).json({
        success: true,
        data: {
          razorpayOrderId: result.razorpayOrderId,
          amount: result.amount,
          currency: result.currency,
          keyId: result.keyId,
          authorizationId: result.authorizationId,
        },
      });
    } catch (err) {
      if (err instanceof RazorpayOrderCreationError || err instanceof PaymentAuthorizationError) {
        res.status(err.statusCode).json({ success: false, message: err.message });
        return;
      }
      next(err);
    }
  };
}
