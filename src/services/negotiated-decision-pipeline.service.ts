import { negotiateCommercialDecision } from './negotiation.service';
import { validateCommercialDecision } from './decision-validator.service';
import { createOfferFromProposal } from './offer.service';
import { OfferValidationError } from './offer.errors';
import { DecisionInput } from '../types/decision-contract.types';
import { BuyerIntent, NegotiatedPipelineOutcome, NegotiationOptions } from '../types/negotiation.types';
import { LlmProvider } from '../types/llm-provider.types';

/**
 * The full negotiated path — see docs/decision-contract.md §19.4:
 * negotiateCommercialDecision (bounded turn loop, grounds continuously) →
 * validateCommercialDecision (unchanged) → the NEW buyer-budget gate → the
 * unchanged createOfferFromProposal. "Grounded" (AGREED) is never treated as
 * "valid" or "affordable" — both remaining gates run, in order, and either
 * can end things with no Offer created.
 *
 * `decision-validator.service.ts` and `offer.service.ts` are not modified —
 * the budget gate is purely additive, checked here using only
 * `validation.calculated.finalAmount` (the Validator's own recomputation),
 * never an agent's `agentEstimate` or self-reported claim.
 *
 * Accepted, documented inefficiency (§19.4): `createOfferFromProposal`
 * re-runs `validateCommercialDecision` internally when it persists — a
 * successful negotiated Offer computes `calculated` twice. Both calls are
 * pure/deterministic and always agree; this trade-off avoids modifying
 * offer.service.ts at all.
 */
export async function runNegotiatedCommercialDecisionPipeline(
  input: DecisionInput,
  buyerIntent: BuyerIntent,
  buyerProvider: LlmProvider,
  merchantProvider: LlmProvider,
  options: NegotiationOptions = {},
): Promise<NegotiatedPipelineOutcome> {
  const outcome = await negotiateCommercialDecision(input, buyerIntent, buyerProvider, merchantProvider, options);

  if (outcome.kind !== 'AGREED') {
    return outcome;
  }

  const { proposal, match, transcript } = outcome;

  const validation = validateCommercialDecision(input, proposal);
  if (!validation.passed) {
    return { kind: 'VALIDATION_FAILED', proposal, validation, transcript };
  }

  if (validation.calculated.finalAmount > buyerIntent.maxTotalAmount) {
    return { kind: 'BUDGET_EXCEEDED', proposal, validation, transcript };
  }

  try {
    const offer = await createOfferFromProposal(input, proposal, match.matchedCandidate);
    return { kind: 'OFFER_CREATED', offer, proposal, match, transcript };
  } catch (err) {
    if (err instanceof OfferValidationError) {
      // Unreachable in practice — we already validated the same (input,
      // proposal) pair above with the same deterministic function. Guarded
      // anyway, since this crosses a trust boundary between two calls.
      return { kind: 'VALIDATION_FAILED', proposal, validation: err.validation, transcript };
    }
    throw err;
  }
}
