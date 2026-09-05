import { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';
import { Offer } from '../models/offer.model';
import { acceptOffer } from '../services/offer-acceptance.service';
import { OfferAcceptanceError } from '../services/offer-acceptance.errors';
import { OrderDocument } from '../models/order.model';
import { ApiErrorResponse, ApiSuccessResponse } from '../types';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

// --- Request parsing (allow-list extraction) --------------------------------

export interface ParsedAcceptOfferRequestBody {
  customerId?: Types.ObjectId;
}

export type ParseAcceptOfferRequestBodyResult =
  | { ok: true; value: ParsedAcceptOfferRequestBody }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extracts ONLY customerId from the raw request body — an explicit
 * allow-list, never a spread/cast of the raw body. `merchantId`, `amount`,
 * `price`, `cost`, `lineItems`, `strategy`, `discount`, `orderStatus`, and
 * anything else the client sends is simply never read, so it can never
 * reach the created Order. Mirrors decision.controller.ts's
 * parseDecisionRequestBody at this different endpoint.
 */
export function parseAcceptOfferRequestBody(body: unknown): ParseAcceptOfferRequestBodyResult {
  if (body === undefined || body === null) {
    return { ok: true, value: {} };
  }
  if (!isPlainObject(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  if (body.customerId === undefined) {
    return { ok: true, value: {} };
  }
  if (typeof body.customerId !== 'string' || !OBJECT_ID_PATTERN.test(body.customerId)) {
    return { ok: false, error: 'customerId must be a valid id when present.' };
  }
  return { ok: true, value: { customerId: new Types.ObjectId(body.customerId) } };
}

// --- Response shaping --------------------------------------------------------

function serializeOrder(order: OrderDocument) {
  return {
    id: order._id.toString(),
    merchantId: order.merchantId.toString(),
    customerId: order.customerId.toString(),
    offerId: order.offerId.toString(),
    lineItems: order.lineItems.map((item) => ({
      productId: item.productId.toString(),
      name: item.name,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      unitCost: item.unitCost,
    })),
    amount: order.amount,
    currency: order.currency,
    orderStatus: order.orderStatus,
    paymentStatus: order.paymentStatus,
  };
}

type AcceptOfferResponseData = { order: ReturnType<typeof serializeOrder> };
type AcceptOfferResponse = Response<ApiSuccessResponse<AcceptOfferResponseData> | ApiErrorResponse>;

/**
 * request → validate offerId/body shape → resolve merchant FROM THE OFFER'S
 * OWN PERSISTED RECORD (never a caller-supplied/server-configured merchant —
 * merchant selection is a discovery outcome, see
 * docs/decision-contract.md's cross-merchant discovery section) →
 * acceptOffer (unchanged business logic) → map result to HTTP response.
 * Contains no Offer/Order business logic itself — validation, status
 * transition, and persistence all remain in offer-acceptance.service.ts.
 *
 * An unresolvable offerId is indistinguishable from any other lookup
 * failure (404) — there is no separate "wrong merchant" case to test for
 * anymore, since there is no merchant context independent of the Offer
 * itself for a caller to get wrong.
 */
export function createAcceptOfferController(): (
  req: Request,
  res: AcceptOfferResponse,
  next: NextFunction,
) => Promise<void> {
  return async function acceptOfferHandler(req: Request, res: AcceptOfferResponse, next: NextFunction): Promise<void> {
    const offerIdRaw = req.params.offerId;
    if (typeof offerIdRaw !== 'string' || !OBJECT_ID_PATTERN.test(offerIdRaw)) {
      res.status(400).json({ success: false, message: 'offerId must be a valid id.' });
      return;
    }

    const parsedBody = parseAcceptOfferRequestBody(req.body);
    if (!parsedBody.ok) {
      res.status(400).json({ success: false, message: parsedBody.error });
      return;
    }

    try {
      const offerId = new Types.ObjectId(offerIdRaw);
      const offer = await Offer.findById(offerId).select('merchantId');
      if (!offer) {
        res.status(404).json({ success: false, message: `Offer ${offerIdRaw} was not found.` });
        return;
      }

      const { order, alreadyAccepted } = await acceptOffer({
        offerId,
        merchantId: offer.merchantId,
        customerId: parsedBody.value.customerId,
      });

      res.status(alreadyAccepted ? 200 : 201).json({ success: true, data: { order: serializeOrder(order) } });
    } catch (err) {
      if (err instanceof OfferAcceptanceError) {
        res.status(err.statusCode).json({ success: false, message: err.message });
        return;
      }
      next(err);
    }
  };
}
