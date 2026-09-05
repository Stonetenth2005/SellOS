import { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';
import { resolveDemoMerchantId } from './decision.controller';
import { buildDecisionInput } from '../services/decision-input-builder.service';
import { DecisionInputAssemblyError } from '../services/decision-input-builder.errors';
import { runNegotiatedCommercialDecisionPipeline } from '../services/negotiated-decision-pipeline.service';
import { createGroqProviderFromEnv } from '../services/groq-llm-provider.service';
import { OfferDocument } from '../models/offer.model';
import { ApiErrorResponse, ApiSuccessResponse } from '../types';
import { LlmProvider } from '../types/llm-provider.types';
import { BuyerIntent, NegotiationTurn } from '../types/negotiation.types';
import { CommercialDecisionValidation } from '../types/decision-contract.types';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

// --- Request parsing (allow-list extraction) --------------------------------

export interface ParsedNegotiationRequestBody {
  requestedItems: Array<{ productId: Types.ObjectId; quantity: number }>;
  customerId?: Types.ObjectId;
  maxTotalAmount: number;
}

export type ParseNegotiationRequestBodyResult =
  | { ok: true; value: ParsedNegotiationRequestBody }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extracts ONLY requestedItems/customerId/maxTotalAmount from the raw
 * request body — an explicit allow-list, mirroring
 * decision.controller.ts's parseDecisionRequestBody exactly. `merchantId`,
 * `price`, `cost`, `finalAmount`, and anything else the client sends is
 * simply never read.
 */
export function parseNegotiationRequestBody(body: unknown): ParseNegotiationRequestBodyResult {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const requestedItemsRaw = body.requestedItems;
  if (!Array.isArray(requestedItemsRaw) || requestedItemsRaw.length === 0) {
    return { ok: false, error: 'requestedItems must be a non-empty array.' };
  }

  const requestedItems: ParsedNegotiationRequestBody['requestedItems'] = [];
  for (const entry of requestedItemsRaw) {
    if (!isPlainObject(entry)) {
      return { ok: false, error: 'Each requestedItems entry must be an object.' };
    }
    const { productId, quantity } = entry;
    if (typeof productId !== 'string' || !OBJECT_ID_PATTERN.test(productId)) {
      return { ok: false, error: 'Each requestedItems entry must have a valid productId.' };
    }
    if (!Number.isInteger(quantity) || (quantity as number) <= 0) {
      return { ok: false, error: 'Each requestedItems entry must have a positive integer quantity.' };
    }
    requestedItems.push({ productId: new Types.ObjectId(productId), quantity: quantity as number });
  }

  let customerId: Types.ObjectId | undefined;
  if (body.customerId !== undefined) {
    if (typeof body.customerId !== 'string' || !OBJECT_ID_PATTERN.test(body.customerId)) {
      return { ok: false, error: 'customerId must be a valid id when present.' };
    }
    customerId = new Types.ObjectId(body.customerId);
  }

  const maxTotalAmountRaw = body.maxTotalAmount;
  if (!Number.isInteger(maxTotalAmountRaw) || (maxTotalAmountRaw as number) <= 0) {
    return { ok: false, error: 'maxTotalAmount must be a positive integer.' };
  }

  return { ok: true, value: { requestedItems, customerId, maxTotalAmount: maxTotalAmountRaw as number } };
}

// --- Provider wiring (application boundary, constructed once) -------------
//
// This is the "provider construction point" — the ONE place that decides
// which concrete LlmProvider backs /negotiations. Switched from Gemini to
// Groq because Gemini's free-tier daily quota (20 requests/day on
// gemini-3.6-flash) is exhausted trivially by a single demo negotiation —
// see docs/decision-contract.md. This is a deliberate, minimal exception to
// leaving this controller otherwise untouched: only the import and this one
// function's body changed — request parsing, error mapping, response
// shapes, and every negotiation/grounding/validation call are unchanged.
// gemini-llm-provider.service.ts itself is untouched and still fully
// functional — switching back is a one-line revert of this function.
//
// A separate lazy singleton from decision.controller.ts's (which still
// defaults to Gemini) — that file's own cache is private/module-scoped and
// intentionally left untouched.

let cachedProvider: LlmProvider | undefined;
function getDefaultNegotiationProvider(): LlmProvider {
  if (!cachedProvider) {
    cachedProvider = createGroqProviderFromEnv();
  }
  return cachedProvider;
}

// --- Response shaping --------------------------------------------------------

export function serializeOffer(offer: OfferDocument) {
  return {
    id: offer._id.toString(),
    /** Diagnostic only — a discovery outcome, never something the shopper selected. See docs/decision-contract.md's cross-merchant discovery section. */
    merchantId: offer.merchantId.toString(),
    strategy: offer.strategy,
    lineItems: offer.lineItems.map((item) => ({
      productId: item.productId.toString(),
      name: item.name,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      unitCost: item.unitCost,
    })),
    originalAmount: offer.originalAmount,
    discountAmount: offer.discountAmount,
    finalAmount: offer.finalAmount,
    expectedMarginAmount: offer.expectedMarginAmount,
    expectedMarginPercent: offer.expectedMarginPercent,
    explanation: offer.explanation,
    policyValidation: offer.policyValidation,
    status: offer.status,
    expiresAt: offer.expiresAt,
  };
}

export function serializeTranscript(transcript: NegotiationTurn[]) {
  return transcript.map((turn) => ({
    actor: turn.actor,
    action: turn.action,
    message: turn.message,
    proposal: turn.proposal
      ? {
          strategy: turn.proposal.strategy,
          lineItems: turn.proposal.lineItems.map((item) => ({
            productId: item.productId.toString(),
            quantity: item.quantity,
          })),
          proposedDiscountPercentage: turn.proposal.proposedDiscountPercentage,
          explanation: turn.proposal.explanation,
        }
      : undefined,
  }));
}

export function formatViolations(validation: CommercialDecisionValidation): string {
  return validation.violations.map((v) => `${v.rule} (${v.message})`).join('; ');
}

type NegotiationResponseData =
  | { outcome: 'OFFER_CREATED'; offer: ReturnType<typeof serializeOffer>; transcript: ReturnType<typeof serializeTranscript> }
  | { outcome: 'NO_AGREEMENT'; transcript: ReturnType<typeof serializeTranscript> };

type NegotiationResponse = Response<ApiSuccessResponse<NegotiationResponseData> | ApiErrorResponse>;

export interface NegotiationControllerDeps {
  resolveMerchantId?: () => Types.ObjectId;
  getBuyerProvider?: () => LlmProvider;
  getMerchantProvider?: () => LlmProvider;
}

/**
 * request → validate shape → assemble DecisionInput (server-derived
 * merchant only, unchanged) → runNegotiatedCommercialDecisionPipeline → map
 * outcome → HTTP response. Contains no negotiation/grounding/validation
 * logic itself — see docs/decision-contract.md §19.8.
 */
export function createNegotiationController(
  deps: NegotiationControllerDeps = {},
): (req: Request, res: NegotiationResponse, next: NextFunction) => Promise<void> {
  const resolveMerchantId = deps.resolveMerchantId ?? resolveDemoMerchantId;
  const getBuyerProvider = deps.getBuyerProvider ?? getDefaultNegotiationProvider;
  const getMerchantProvider = deps.getMerchantProvider ?? getDefaultNegotiationProvider;

  return async function negotiate(req: Request, res: NegotiationResponse, next: NextFunction): Promise<void> {
    const parsed = parseNegotiationRequestBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ success: false, message: parsed.error });
      return;
    }

    try {
      const merchantId = resolveMerchantId();
      const input = await buildDecisionInput({
        merchantId,
        requestedItems: parsed.value.requestedItems,
        customerId: parsed.value.customerId,
      });

      const buyerIntent: BuyerIntent = { maxTotalAmount: parsed.value.maxTotalAmount };
      const outcome = await runNegotiatedCommercialDecisionPipeline(
        input,
        buyerIntent,
        getBuyerProvider(),
        getMerchantProvider(),
      );

      switch (outcome.kind) {
        case 'OFFER_CREATED':
          res.status(201).json({
            success: true,
            data: {
              outcome: 'OFFER_CREATED',
              offer: serializeOffer(outcome.offer),
              transcript: serializeTranscript(outcome.transcript),
            },
          });
          return;
        case 'NO_AGREEMENT':
          res.status(200).json({
            success: true,
            data: { outcome: 'NO_AGREEMENT', transcript: serializeTranscript(outcome.transcript) },
          });
          return;
        case 'UNGROUNDED':
          res.status(422).json({
            success: false,
            message: 'The negotiated proposal could not be matched to any available commercial option.',
          });
          return;
        case 'VALIDATION_FAILED':
          res.status(409).json({
            success: false,
            message: `Negotiated terms failed policy validation: ${formatViolations(outcome.validation)}`,
          });
          return;
        case 'BUDGET_EXCEEDED':
          res.status(409).json({
            success: false,
            message: "The negotiated terms exceed the buyer's maximum budget.",
          });
          return;
        case 'MALFORMED':
          res.status(502).json({
            success: false,
            message: 'The negotiation service returned an unusable response. Please try again.',
          });
          return;
        case 'PROVIDER_ERROR':
          res.status(503).json({
            success: false,
            message: 'The negotiation service is temporarily unavailable. Please try again.',
          });
          return;
        case 'NEGOTIATION_TIMEOUT':
          res.status(504).json({
            success: false,
            message: 'The negotiation did not complete within the allotted time. Please try again.',
          });
          return;
      }
    } catch (err) {
      if (err instanceof DecisionInputAssemblyError) {
        res.status(err.statusCode).json({ success: false, message: err.message });
        return;
      }
      next(err);
    }
  };
}
