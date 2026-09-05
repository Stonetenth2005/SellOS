import { NextFunction, Request, Response } from 'express';
import { serializeOffer, serializeTranscript, formatViolations } from './negotiation.controller';
import { runNaturalLanguageNegotiation } from '../services/natural-language-negotiation.service';
import { sanitizeExtractedFields } from '../services/customer-intent-validator.service';
import { DecisionInputAssemblyError } from '../services/decision-input-builder.errors';
import { createGroqProviderFromEnv } from '../services/groq-llm-provider.service';
import { LlmProvider } from '../types/llm-provider.types';
import { AccumulatedIntentFields, ReadyCustomerIntent } from '../types/customer-intent.types';
import { ApiErrorResponse, ApiSuccessResponse } from '../types';

const MAX_MESSAGE_LENGTH = 2000;
const MAX_CUSTOMER_REF_LENGTH = 200;

// --- Request parsing (allow-list extraction) --------------------------------

export interface ParsedNaturalLanguageRequestBody {
  message: string;
  customerRef: string;
  previousIntent?: AccumulatedIntentFields;
}

export type ParseNaturalLanguageRequestBodyResult =
  | { ok: true; value: ParsedNaturalLanguageRequestBody }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extracts ONLY message/customerRef/previousIntent from the raw request body
 * — mirrors every other controller's allow-list parsing exactly. `customerRef`
 * is the authoritative, cross-merchant shopper identity (see
 * payment-authorization.model.ts) — required, since it carries the spending
 * constraints the rest of the flow authorizes against; merchant identity is
 * NOT accepted here at all, since discovery selects it (see
 * catalog-search.service.ts's findBestMatchingProductAcrossMerchants).
 * `previousIntent` is client-echoed state (see docs/decision-contract.md) —
 * it is NEVER trusted as-is: it passes through the same
 * sanitizeExtractedFields deterministic bounds-checking as a fresh LLM
 * extraction, so a tampered echo can smuggle nothing unsafe through it.
 */
export function parseNaturalLanguageRequestBody(body: unknown): ParseNaturalLanguageRequestBodyResult {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const { message, customerRef, previousIntent } = body;
  if (typeof message !== 'string' || message.trim().length === 0) {
    return { ok: false, error: 'message must be a non-empty string.' };
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return { ok: false, error: `message must be at most ${MAX_MESSAGE_LENGTH} characters.` };
  }

  if (typeof customerRef !== 'string' || customerRef.length === 0 || customerRef.length > MAX_CUSTOMER_REF_LENGTH) {
    return { ok: false, error: 'customerRef must be a non-empty string.' };
  }

  const sanitizedPreviousIntent =
    previousIntent !== undefined ? sanitizeExtractedFields(previousIntent) : undefined;

  return {
    ok: true,
    value: { message, customerRef, previousIntent: sanitizedPreviousIntent },
  };
}

// --- Provider wiring (application boundary, constructed once) -------------
//
// One shared, lazily-constructed Groq provider for intent extraction AND
// both negotiation roles — the SAME reuse pattern negotiation.controller.ts
// already uses for its own buyer/merchant roles. No second LLM SDK, no
// bypass of the LlmProvider abstraction.

let cachedProvider: LlmProvider | undefined;
function getDefaultProvider(): LlmProvider {
  if (!cachedProvider) {
    cachedProvider = createGroqProviderFromEnv();
  }
  return cachedProvider;
}

// --- Response shaping --------------------------------------------------------

function serializeIntent(intent: ReadyCustomerIntent) {
  return {
    query: intent.query,
    maxBudget: intent.maxBudget,
    currency: intent.currency,
    preferences: intent.preferences,
    quantity: intent.quantity,
  };
}

type NaturalLanguageNegotiationResponse = Response<ApiSuccessResponse<Record<string, unknown>> | ApiErrorResponse>;

export interface NaturalLanguageNegotiationControllerDeps {
  getIntentProvider?: () => LlmProvider;
  getBuyerProvider?: () => LlmProvider;
  getMerchantProvider?: () => LlmProvider;
}

/**
 * request -> validate shape -> runNaturalLanguageNegotiation (unchanged
 * business logic underneath — extraction, deterministic validation,
 * cross-merchant catalogue resolution, then the EXISTING negotiation
 * pipeline) -> map outcome -> HTTP response. Every outcome the EXISTING
 * negotiated pipeline can produce is reported with the exact same status
 * code/shape as POST /negotiations' structured path (reusing its
 * serializeOffer/serializeTranscript/formatViolations) — this endpoint only
 * adds two new, earlier outcomes: NEEDS_CLARIFICATION and NO_MATCHING_PRODUCT.
 * There is no merchant to resolve here at all: merchant selection is a
 * discovery outcome (surfaced on the created Offer, e.g. `offer.merchantId`),
 * never a request input.
 */
export function createNaturalLanguageNegotiationController(
  deps: NaturalLanguageNegotiationControllerDeps = {},
): (req: Request, res: NaturalLanguageNegotiationResponse, next: NextFunction) => Promise<void> {
  const getIntentProvider = deps.getIntentProvider ?? getDefaultProvider;
  const getBuyerProvider = deps.getBuyerProvider ?? getDefaultProvider;
  const getMerchantProvider = deps.getMerchantProvider ?? getDefaultProvider;

  return async function negotiateFromMessage(
    req: Request,
    res: NaturalLanguageNegotiationResponse,
    next: NextFunction,
  ): Promise<void> {
    const parsed = parseNaturalLanguageRequestBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ success: false, message: parsed.error });
      return;
    }

    try {
      const outcome = await runNaturalLanguageNegotiation(
        {
          customerRef: parsed.value.customerRef,
          message: parsed.value.message,
          previousIntent: parsed.value.previousIntent,
        },
        getIntentProvider(),
        getBuyerProvider(),
        getMerchantProvider(),
      );

      switch (outcome.kind) {
        case 'NEEDS_CLARIFICATION':
          res.status(200).json({
            success: true,
            data: { outcome: 'NEEDS_CLARIFICATION', question: outcome.question, missing: outcome.missing, partial: outcome.partial },
          });
          return;
        case 'NO_MATCHING_PRODUCT':
          res.status(200).json({ success: true, data: { outcome: 'NO_MATCHING_PRODUCT', intent: serializeIntent(outcome.intent) } });
          return;
        case 'INTENT_PROVIDER_ERROR':
          res.status(503).json({ success: false, message: 'The intent understanding service is temporarily unavailable. Please try again.' });
          return;
        case 'OFFER_CREATED':
          res.status(201).json({
            success: true,
            data: {
              outcome: 'OFFER_CREATED',
              offer: serializeOffer(outcome.offer),
              transcript: serializeTranscript(outcome.transcript),
              intent: serializeIntent(outcome.intent),
            },
          });
          return;
        case 'NO_AGREEMENT':
          res.status(200).json({
            success: true,
            data: { outcome: 'NO_AGREEMENT', transcript: serializeTranscript(outcome.transcript), intent: serializeIntent(outcome.intent) },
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
          res.status(409).json({ success: false, message: "The negotiated terms exceed the customer's stated budget." });
          return;
        case 'MALFORMED':
          res.status(502).json({ success: false, message: 'The negotiation service returned an unusable response. Please try again.' });
          return;
        case 'PROVIDER_ERROR':
          res.status(503).json({ success: false, message: 'The negotiation service is temporarily unavailable. Please try again.' });
          return;
        case 'NEGOTIATION_TIMEOUT':
          res.status(504).json({ success: false, message: 'The negotiation did not complete within the allotted time. Please try again.' });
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
