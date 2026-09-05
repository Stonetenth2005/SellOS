import { Customer } from '../models/customer.model';
import { buildDecisionInput } from './decision-input-builder.service';
import { runNegotiatedCommercialDecisionPipeline } from './negotiated-decision-pipeline.service';
import { extractCustomerIntentFields } from './customer-intent-extractor.service';
import { mergeIntentFields, resolveCustomerIntent } from './customer-intent-validator.service';
import { findBestMatchingProductAcrossMerchants, MatchedProduct } from './catalog-search.service';
import { recordAuditEvent } from './audit-log.service';
import { AccumulatedIntentFields, ReadyCustomerIntent } from '../types/customer-intent.types';
import { NegotiatedPipelineOutcome, NegotiationOptions } from '../types/negotiation.types';
import { LlmProvider } from '../types/llm-provider.types';
import { Types } from 'mongoose';

export interface RunNaturalLanguageNegotiationParams {
  /** The authoritative, cross-merchant shopper identity — never a raw Customer._id, see payment-authorization.model.ts. */
  customerRef: string;
  message: string;
  /** Echoed back by the client from a prior NEEDS_CLARIFICATION response — see docs/decision-contract.md. */
  previousIntent?: AccumulatedIntentFields;
}

export type NaturalLanguageNegotiationOutcome =
  | { kind: 'NEEDS_CLARIFICATION'; question: string; missing: string[]; partial: AccumulatedIntentFields }
  | ({ kind: 'NO_MATCHING_PRODUCT' } & { intent: ReadyCustomerIntent })
  | { kind: 'INTENT_PROVIDER_ERROR'; error: string }
  | (NegotiatedPipelineOutcome & { intent: ReadyCustomerIntent });

/**
 * The natural-language entry point into the EXISTING negotiation pipeline —
 * see docs/decision-contract.md's natural-language intent and cross-merchant
 * discovery sections. Composes, but never duplicates: extractCustomerIntentFields
 * (language understanding only) -> mergeIntentFields/resolveCustomerIntent
 * (deterministic gate) -> findBestMatchingProductAcrossMerchants
 * (deterministic, cross-merchant catalogue resolution — merchant selection is
 * this call's OUTPUT, never an input) -> buildDecisionInput +
 * runNegotiatedCommercialDecisionPipeline (UNCHANGED, merchant-scoped exactly
 * as before).
 *
 * The LLM never supplies requestedItems, a productId, a merchant, or a final
 * amount — `buyerIntent.maxTotalAmount` comes from the
 * deterministically-validated `intent.maxBudget`, which the existing
 * BUDGET_EXCEEDED gate (unchanged) still independently enforces against the
 * Validator's own calculated amount, never the agent's claim.
 */
export async function runNaturalLanguageNegotiation(
  params: RunNaturalLanguageNegotiationParams,
  intentProvider: LlmProvider,
  buyerProvider: LlmProvider,
  merchantProvider: LlmProvider,
  options: NegotiationOptions = {},
): Promise<NaturalLanguageNegotiationOutcome> {
  const extraction = await extractCustomerIntentFields({ message: params.message }, intentProvider);
  if (extraction.kind === 'PROVIDER_ERROR') {
    return { kind: 'INTENT_PROVIDER_ERROR', error: extraction.error };
  }

  const merged = mergeIntentFields(params.previousIntent, extraction.fields);
  const intent = resolveCustomerIntent(merged);

  if (intent.status === 'NEEDS_CLARIFICATION') {
    return { kind: 'NEEDS_CLARIFICATION', question: intent.question, missing: intent.missing, partial: intent.partial };
  }

  const match = await findBestMatchingProductAcrossMerchants({
    query: intent.query,
    maxBudget: intent.maxBudget,
    quantity: intent.quantity,
    preferences: intent.preferences,
  });

  if (!match) {
    return { kind: 'NO_MATCHING_PRODUCT', intent };
  }

  // Merchant selection is now discovery's OUTPUT (match.merchantId), not
  // something the caller supplied. buildDecisionInput/the negotiation
  // pipeline are still merchant-scoped exactly as before, so the shopper's
  // cross-merchant customerRef needs a merchant-scoped Customer document for
  // whichever merchant was just discovered — auto-provisioned on demand,
  // once per (merchant, customerRef) pair, since a shopper may be discovered
  // into a merchant they've never transacted with before.
  const customer = await Customer.findOneAndUpdate(
    { merchantId: match.merchantId, customerRef: params.customerRef },
    { $setOnInsert: { merchantId: match.merchantId, customerRef: params.customerRef } },
    { upsert: true, new: true },
  );
  if (!customer) {
    throw new Error(
      `Failed to provision a Customer record for customerRef ${params.customerRef} at merchant ${match.merchantId.toString()}.`,
    );
  }

  await recordDiscoveryAuditEvents({ merchantId: match.merchantId, customerId: customer._id, message: params.message, intent, match });

  const input = await buildDecisionInput({
    merchantId: match.merchantId,
    requestedItems: [{ productId: match.productId, quantity: intent.quantity }],
    customerId: customer._id,
  });

  const pipelineOutcome = await runNegotiatedCommercialDecisionPipeline(
    input,
    { maxTotalAmount: intent.maxBudget },
    buyerProvider,
    merchantProvider,
    options,
  );

  await recordPipelineOutcomeAuditEvent({ merchantId: match.merchantId, customerId: customer._id, outcome: pipelineOutcome });

  return { ...pipelineOutcome, intent };
}

// --- Merchant Console "Live Activity" wiring (docs/decision-contract.md §26) --
//
// Additive only: never changes what runNaturalLanguageNegotiation returns or
// how it behaves, only records what already happened via the EXISTING,
// previously-unwritten AuditEvent model. Deliberately stops before any
// payment/authorization stage — those files are not touched by this change.

async function recordDiscoveryAuditEvents(params: {
  merchantId: Types.ObjectId;
  customerId: Types.ObjectId;
  message: string;
  intent: ReadyCustomerIntent;
  match: MatchedProduct;
}): Promise<void> {
  const { merchantId, customerId, message, intent, match } = params;

  await recordAuditEvent({
    merchantId,
    customerId,
    eventType: 'INTENT_RECEIVED',
    actor: { type: 'CUSTOMER' },
    summary: `Customer intent: "${message}"`,
    metadata: { query: intent.query, maxBudget: intent.maxBudget, currency: intent.currency, preferences: intent.preferences, quantity: intent.quantity },
  });

  await recordAuditEvent({
    merchantId,
    customerId,
    eventType: 'CATALOG_SEARCHED',
    actor: { type: 'SYSTEM' },
    summary: `Searched the catalogue for "${intent.query}".`,
  });

  await recordAuditEvent({
    merchantId,
    customerId,
    eventType: 'PRODUCT_SELECTED',
    actor: { type: 'SYSTEM' },
    summary: `Matched product "${match.name}" (₹${(match.price / 100).toFixed(2)}).`,
    metadata: { productId: match.productId.toString(), price: match.price },
  });
}

async function recordPipelineOutcomeAuditEvent(params: {
  merchantId: Types.ObjectId;
  customerId: Types.ObjectId;
  outcome: NegotiatedPipelineOutcome;
}): Promise<void> {
  const { merchantId, customerId, outcome } = params;

  if (outcome.kind === 'OFFER_CREATED') {
    await recordAuditEvent({
      merchantId,
      customerId,
      offerId: outcome.offer._id,
      eventType: 'POLICY_CHECKED',
      actor: { type: 'MERCHANT_AGENT' },
      summary: 'Negotiated terms passed policy validation.',
      policyResult: { passed: true, violations: [] },
    });
    await recordAuditEvent({
      merchantId,
      customerId,
      offerId: outcome.offer._id,
      eventType: 'OFFER_CREATED',
      actor: { type: 'MERCHANT_AGENT' },
      summary: `Offer created: ${outcome.offer.strategy} at ₹${(outcome.offer.finalAmount / 100).toFixed(2)}.`,
      decision: outcome.offer.strategy,
      metadata: { finalAmount: outcome.offer.finalAmount, originalAmount: outcome.offer.originalAmount },
    });
    return;
  }

  if (outcome.kind === 'VALIDATION_FAILED' || outcome.kind === 'BUDGET_EXCEEDED') {
    await recordAuditEvent({
      merchantId,
      customerId,
      eventType: 'POLICY_CHECKED',
      actor: { type: 'MERCHANT_AGENT' },
      summary: outcome.kind === 'BUDGET_EXCEEDED' ? 'Negotiated terms exceeded the customer\'s budget.' : 'Negotiated terms failed policy validation.',
      policyResult: { passed: false, violations: outcome.validation.violations.map((v) => v.message) },
    });
  }
}
