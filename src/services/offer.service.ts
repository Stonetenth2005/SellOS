import { Offer, OfferDocument } from '../models/offer.model';
import { LineItemAttrs } from '../models/shared/line-item.schema';
import { validateCommercialDecision } from './decision-validator.service';
import { productSetMatches } from './candidate-matcher.service';
import { OfferValidationError, UngroundedOfferAttemptError } from './offer.errors';
import {
  AgentProposal,
  CommercialCandidate,
  CommercialDecisionValidation,
  DecisionInput,
  DecisionProduct,
  PolicyViolation,
} from '../types/decision-contract.types';

function idKey(id: { toString(): string }): string {
  return id.toString();
}

/**
 * Maps a CommercialCandidate onto the AgentProposal shape
 * decision-validator.service.ts expects — no candidate-generation logic is
 * duplicated here, this is purely a shape adapter.
 *
 * Temporary agreed rule (docs/decision-contract.md §12): a DISCOUNT
 * candidate's `discountCeilingPercentage` (the merchant's own policy
 * ceiling — see candidate-generator.service.ts) is used directly as the
 * proposed discount percentage. This is an interim simplification pending a
 * real agent; the validator remains the final authority regardless, so a
 * ceiling that still fails margin/amount checks is still rejected.
 */
function candidateToProposal(candidate: CommercialCandidate): AgentProposal {
  return {
    strategy: candidate.strategy,
    lineItems: candidate.lineItems,
    proposedDiscountPercentage: candidate.strategy === 'DISCOUNT' ? candidate.discountCeilingPercentage : undefined,
    explanation: candidate.reason,
  };
}

function flattenViolation(violation: PolicyViolation): string {
  const limitPart = violation.limit === undefined ? '' : ` (limit: ${violation.limit})`;
  return `${violation.rule}: ${violation.message} [observed: ${violation.observed}]${limitPart}`;
}

/**
 * Persists a validated proposal as an Offer. Shared by both public entry
 * points below — the only two things that ever differ between a
 * candidate-shaped call and a proposal-shaped call are `proposal` itself
 * (whose `lineItems`/`strategy`/`explanation` are what gets persisted) and
 * `validation` (already computed by the caller). Every economic figure
 * comes from `validation.calculated` (itself computed exclusively from live
 * `Product` data — decision-validator.service.ts) — never recomputed here,
 * never read from `proposal`/`candidate`. See docs/decision-contract.md
 * §12.2 for why economics are never computed twice.
 */
async function persistValidatedOffer(
  input: DecisionInput,
  proposal: AgentProposal,
  validation: CommercialDecisionValidation,
): Promise<OfferDocument> {
  const productsById = new Map<string, DecisionProduct>(input.products.map((p) => [idKey(p.productId), p]));

  const lineItems: LineItemAttrs[] = proposal.lineItems.map((item) => {
    const product = productsById.get(idKey(item.productId));
    if (!product) {
      // Unreachable in practice — validation.passed === true guarantees every
      // line item already resolved against input.products (see
      // decision-validator.service.ts's INVALID_LINE_ITEM check). Guarded
      // anyway rather than asserting with `!`, since this crosses a trust
      // boundary between the proposal and persisted state.
      throw new OfferValidationError(validation);
    }
    return {
      productId: product.productId,
      name: product.name,
      quantity: item.quantity,
      unitPrice: product.price, // trusted, live Product data — never the candidate/agent
      unitCost: product.cost, // trusted, live Product data — never the candidate/agent
    };
  });

  return Offer.create({
    merchantId: input.merchantId,
    customerId: input.customer?.customerId,
    policyId: input.policy.policyId,
    strategy: proposal.strategy,
    lineItems,
    originalAmount: validation.calculated.originalAmount,
    discountAmount: validation.calculated.discountAmount,
    finalAmount: validation.calculated.finalAmount,
    expectedMarginAmount: validation.calculated.expectedMarginAmount,
    expectedMarginPercent: validation.calculated.expectedMarginPercent,
    explanation: proposal.explanation,
    policyValidation: {
      passed: validation.passed,
      violations: validation.violations.map(flattenViolation),
      checkedAt: validation.checkedAt,
    },
    status: 'VALIDATED',
  });
}

/**
 * Turns a deterministically-generated CommercialCandidate into a trusted,
 * persisted Offer. The candidate itself carries no price/cost/margin (see
 * candidate-generator.service.ts) — every economic figure on the resulting
 * Offer comes from decision-validator.service.ts's own backend-calculated
 * `calculated` block, which is computed from live Product price/cost in
 * `input.products`, never from the candidate. No candidate-generation logic
 * is duplicated here, and no Offer is persisted when validation fails.
 *
 * Throws OfferValidationError (nothing persisted) when the candidate does
 * not pass validateCommercialDecision.
 */
export async function createOfferFromCandidate(
  input: DecisionInput,
  candidate: CommercialCandidate,
): Promise<OfferDocument> {
  const proposal = candidateToProposal(candidate);
  const validation = validateCommercialDecision(input, proposal);

  if (!validation.passed) {
    throw new OfferValidationError(validation);
  }

  return persistValidatedOffer(input, proposal, validation);
}

/**
 * The agent-driven entry point (docs/decision-contract.md §13's Stage B —
 * see §12.6's originally-flagged gap, now closed). Unlike
 * createOfferFromCandidate, this validates and persists the AGENT'S ACTUAL
 * `proposal` — its own chosen quantities, its own `proposedDiscountPercentage`,
 * its own `explanation` — never a proposal re-derived from the candidate's
 * defaults.
 *
 * `matchedCandidate` is the grounding proof: the caller is expected to have
 * already run `matchProposalToCandidate` (candidate-matcher.service.ts) and
 * pass its `matchedCandidate` through unchanged. This function independently
 * re-checks that `matchedCandidate` actually grounds `proposal` (via the same
 * canonical `productSetMatches` rule the Matcher itself uses) rather than
 * trusting the caller's word for it — the same "never trust, always
 * recheck" principle already applied at every other layer of this contract.
 * This makes "no Offer without prior grounding" a property of this function
 * itself, not merely of however a caller happens to sequence its calls.
 *
 * `strategy === 'NONE'` is unconditionally refused — NONE is an intentional
 * no-recommendation result and is never offerable, independent of whatever
 * decision-validator.service.ts would say about an (empty-line-item) NONE
 * proposal. Grounding is checked and can fail BEFORE validation ever runs —
 * per this milestone's explicit "do not treat grounded as valid" distinction,
 * these are two separate gates, not one.
 *
 * Throws UngroundedOfferAttemptError (nothing persisted, validator never
 * consulted) when the proposal is NONE or matchedCandidate doesn't ground it.
 * Throws OfferValidationError (nothing persisted) when a grounded proposal
 * still fails validateCommercialDecision.
 */
export async function createOfferFromProposal(
  input: DecisionInput,
  proposal: AgentProposal,
  matchedCandidate: CommercialCandidate | undefined,
): Promise<OfferDocument> {
  if (proposal.strategy === 'NONE') {
    throw new UngroundedOfferAttemptError(proposal, 'strategy NONE is an intentional no-recommendation and is never offerable.');
  }
  if (!matchedCandidate || !productSetMatches(matchedCandidate, proposal)) {
    throw new UngroundedOfferAttemptError(
      proposal,
      'no supplied CommercialCandidate grounds this strategy + product set.',
    );
  }

  const validation = validateCommercialDecision(input, proposal);
  if (!validation.passed) {
    throw new OfferValidationError(validation);
  }

  return persistValidatedOffer(input, proposal, validation);
}
