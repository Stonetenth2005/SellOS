import { generateCommercialCandidates } from './candidate-generator.service';
import { AgentProposal, CandidateMatchResult, CommercialCandidate, DecisionInput } from '../types/decision-contract.types';

function idKey(id: { toString(): string }): string {
  return id.toString();
}

/**
 * The single canonical definition of "grounded" (docs/decision-contract.md
 * §13.4): same strategy, and the proposal's line items' productId SET
 * (never quantities, never proposedDiscountPercentage) equals the
 * candidate's productId set exactly — not subset/superset (§13.9.3).
 * Exported so callers that already hold a specific candidate to check
 * against (e.g. offer.service.ts's defensive re-check before persisting —
 * §13's Stage B) reuse this exact rule instead of re-deriving it.
 */
export function productSetMatches(candidate: CommercialCandidate, proposal: AgentProposal): boolean {
  if (candidate.strategy !== proposal.strategy) {
    return false;
  }
  const proposedIds = new Set(proposal.lineItems.map((li) => idKey(li.productId)));
  return candidate.lineItems.length === proposedIds.size && candidate.lineItems.every((li) => proposedIds.has(idKey(li.productId)));
}

/**
 * Grounds an AgentProposal against generateCommercialCandidates' own output
 * for the same DecisionInput — see docs/decision-contract.md §13.4.
 * `strategy === 'NONE'` always matches without a candidate — NONE is never
 * generated (§11.3).
 *
 * Regenerates candidates fresh from `input` rather than trusting a list
 * handed back by a caller/agent — the same anti-staleness principle §5
 * already applies to policy. Pure, synchronous, does not mutate its inputs.
 */
export function matchProposalToCandidate(input: DecisionInput, proposal: AgentProposal): CandidateMatchResult {
  if (proposal.strategy === 'NONE') {
    return { matched: true };
  }

  const candidates = generateCommercialCandidates(input);
  const matchedCandidate = candidates.find((candidate) => productSetMatches(candidate, proposal));

  if (!matchedCandidate) {
    const proposedIds = new Set(proposal.lineItems.map((li) => idKey(li.productId)));
    return {
      matched: false,
      reason: 'UNGROUNDED_PROPOSAL',
      message: `No generated candidate grounds strategy ${proposal.strategy} with product(s) ${[...proposedIds].join(', ')}.`,
    };
  }

  return { matched: true, matchedCandidate };
}
