import { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';
import { env } from '../config';
import { buildDecisionInput } from '../services/decision-input-builder.service';
import { DecisionInputAssemblyError } from '../services/decision-input-builder.errors';
import { runCommercialDecisionPipeline } from '../services/commercial-decision-pipeline.service';
import { createGeminiProviderFromEnv } from '../services/gemini-llm-provider.service';
import { OfferDocument } from '../models/offer.model';
import { ApiErrorResponse, ApiSuccessResponse } from '../types';
import { LlmProvider } from '../types/llm-provider.types';
import { CommercialDecisionValidation } from '../types/decision-contract.types';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

// --- Request parsing (allow-list extraction — see agent-proposal-parser.service.ts
// for the same security property applied at a different trust boundary) ----

export interface ParsedDecisionRequestBody {
  requestedItems: Array<{ productId: Types.ObjectId; quantity: number }>;
  customerId?: Types.ObjectId;
}

export type ParseDecisionRequestBodyResult =
  | { ok: true; value: ParsedDecisionRequestBody }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extracts ONLY requestedItems/customerId from the raw request body — an
 * explicit allow-list, never a spread/cast of the raw body. Anything else a
 * client sends (merchantId, price, cost, finalAmount, policyValidation, ...)
 * is simply never read, so it can never reach DecisionInput — see
 * docs/decision-contract.md §16's trust-boundary table.
 */
export function parseDecisionRequestBody(body: unknown): ParseDecisionRequestBodyResult {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const requestedItemsRaw = body.requestedItems;
  if (!Array.isArray(requestedItemsRaw) || requestedItemsRaw.length === 0) {
    return { ok: false, error: 'requestedItems must be a non-empty array.' };
  }

  const requestedItems: ParsedDecisionRequestBody['requestedItems'] = [];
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

  return { ok: true, value: { requestedItems, customerId } };
}

// --- Demo merchant resolution (docs/decision-contract.md §16) --------------

/**
 * The demo's ONLY merchant-resolution mechanism. Deliberately reads only
 * server configuration — the request is never consulted, so a client cannot
 * ever supply or override this. Throws a plain Error (routed to the generic
 * 500 handler by the controller below, no specifics exposed) on
 * misconfiguration: this is a deployment problem, never something a
 * client's request caused.
 *
 * `rawOverride` exists ONLY for testing the guard logic in isolation,
 * without depending on whatever DEMO_MERCHANT_ID happens to be set to in the
 * environment actually running the tests — `env.config.ts` snapshots
 * process.env once at import time (like every field there), so there is no
 * other way to exercise the "unset"/"invalid" branches deterministically
 * once a real DEMO_MERCHANT_ID is configured (as it must be for the demo to
 * work at all). Production code never passes this — the real call site
 * below always calls `resolveDemoMerchantId()` with no argument.
 */
export function resolveDemoMerchantId(rawOverride?: string): Types.ObjectId {
  const raw = rawOverride ?? env.demoMerchantId;
  if (!raw || !OBJECT_ID_PATTERN.test(raw)) {
    throw new Error('DEMO_MERCHANT_ID is not configured or is not a valid id.');
  }
  return new Types.ObjectId(raw);
}

// --- Provider wiring (application boundary, constructed once) -------------

let cachedProvider: LlmProvider | undefined;
function getDefaultGeminiProvider(): LlmProvider {
  if (!cachedProvider) {
    cachedProvider = createGeminiProviderFromEnv();
  }
  return cachedProvider;
}

// --- Response shaping --------------------------------------------------------

function serializeOffer(offer: OfferDocument) {
  return {
    id: offer._id.toString(),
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

function formatViolations(validation: CommercialDecisionValidation): string {
  return validation.violations.map((v) => `${v.rule} (${v.message})`).join('; ');
}

type DecisionResponseData =
  | { outcome: 'OFFER_CREATED'; offer: ReturnType<typeof serializeOffer> }
  | { outcome: 'NO_RECOMMENDATION'; explanation: string };

type DecisionResponse = Response<ApiSuccessResponse<DecisionResponseData> | ApiErrorResponse>;

export interface CommercialDecisionControllerDeps {
  getProvider?: () => LlmProvider;
  resolveMerchantId?: () => Types.ObjectId;
}

/**
 * request → validate shape → assemble DecisionInput (server-derived
 * merchant only) → runCommercialDecisionPipeline (unchanged) → map
 * PipelineOutcome → HTTP response. Contains no candidate generation, LLM
 * reasoning, grounding, policy validation, or Offer persistence logic
 * itself — those all remain exactly where docs/decision-contract.md §11-§14
 * already put them; this file only adapts them to HTTP.
 *
 * `getProvider`/`resolveMerchantId` default to the real Gemini provider
 * (constructed once, lazily) and the real DEMO_MERCHANT_ID resolution —
 * tests override both to avoid any network call or real env dependency.
 */
export function createCommercialDecisionController(
  deps: CommercialDecisionControllerDeps = {},
): (req: Request, res: DecisionResponse, next: NextFunction) => Promise<void> {
  const getProvider = deps.getProvider ?? getDefaultGeminiProvider;
  const resolveMerchantId = deps.resolveMerchantId ?? resolveDemoMerchantId;

  return async function createCommercialDecision(req: Request, res: DecisionResponse, next: NextFunction): Promise<void> {
    const parsed = parseDecisionRequestBody(req.body);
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

      const outcome = await runCommercialDecisionPipeline(input, getProvider());

      switch (outcome.kind) {
        case 'OFFER_CREATED':
          res.status(201).json({ success: true, data: { outcome: 'OFFER_CREATED', offer: serializeOffer(outcome.offer) } });
          return;
        case 'NO_RECOMMENDATION':
          res
            .status(200)
            .json({ success: true, data: { outcome: 'NO_RECOMMENDATION', explanation: outcome.proposal.explanation } });
          return;
        case 'UNGROUNDED':
          res.status(422).json({
            success: false,
            message: 'The recommended action could not be matched to any available commercial option.',
          });
          return;
        case 'VALIDATION_FAILED':
          res.status(409).json({
            success: false,
            message: `Commercial decision failed policy validation: ${formatViolations(outcome.validation)}`,
          });
          return;
        case 'MALFORMED':
          res.status(502).json({
            success: false,
            message: 'The commercial decision service returned an unusable response. Please try again.',
          });
          return;
        case 'PROVIDER_ERROR':
          res.status(503).json({
            success: false,
            message: 'The commercial decision service is temporarily unavailable. Please try again.',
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
