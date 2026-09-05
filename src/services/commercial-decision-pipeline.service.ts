import { OfferDocument } from '../models/offer.model';
import { proposeCommercialDecision, CommercialAgentOptions } from './commercial-agent.service';
import { createOfferFromProposal } from './offer.service';
import { OfferValidationError } from './offer.errors';
import {
  AgentProposal,
  CandidateMatchResult,
  CommercialDecisionValidation,
  DecisionInput,
} from '../types/decision-contract.types';
import { LlmProvider } from '../types/llm-provider.types';

/**
 * The single end-to-end entry point for Stage B (docs/decision-contract.md
 * §13/§14): Agent → Candidate Matcher → Deterministic Validator → Offer
 * Service → persisted Offer. Composes proposeCommercialDecision (Stage A —
 * unchanged) with createOfferFromProposal (§13's Stage B). Every outcome
 * kind stays explicitly distinct — the LLM cannot bypass grounding or
 * validation to reach `OFFER_CREATED` by any path:
 *
 *  - OFFER_CREATED: grounded AND validated — the only kind with a persisted Offer.
 *  - VALIDATION_FAILED: grounded, but decision-validator.service.ts rejected it.
 *  - UNGROUNDED: parsed successfully, but the Candidate Matcher rejected it —
 *    grounding was never established, so the Validator was never consulted
 *    (grounded ≠ valid — both gates are independent, per this milestone's
 *    explicit instruction).
 *  - NO_RECOMMENDATION: strategy === 'NONE' — an intentional no-recommendation
 *    result, never offerable, distinct from every failure kind above.
 *  - MALFORMED / PROVIDER_ERROR: unchanged from Stage A (commercial-agent.service.ts)
 *    — never silently treated as NO_RECOMMENDATION or any proposal.
 */
export type PipelineOutcome =
  | { kind: 'OFFER_CREATED'; offer: OfferDocument; proposal: AgentProposal; match: CandidateMatchResult }
  | { kind: 'NO_RECOMMENDATION'; proposal: AgentProposal }
  | { kind: 'UNGROUNDED'; proposal: AgentProposal; match: CandidateMatchResult }
  | { kind: 'VALIDATION_FAILED'; proposal: AgentProposal; validation: CommercialDecisionValidation }
  | { kind: 'MALFORMED'; error: string }
  | { kind: 'PROVIDER_ERROR'; error: string };

/**
 * Runs the full Agent → Candidate Matcher → Deterministic Validator → Offer
 * Service pipeline for one DecisionInput. Never persists an Offer before
 * successful parsing, successful grounding, and successful deterministic
 * validation have all already happened, in that order — see PipelineOutcome
 * above for how each failure point is reported. Does not mutate `input`.
 */
export async function runCommercialDecisionPipeline(
  input: DecisionInput,
  provider: LlmProvider,
  options: CommercialAgentOptions = {},
): Promise<PipelineOutcome> {
  const agentOutcome = await proposeCommercialDecision(input, provider, options);

  if (agentOutcome.kind === 'PROVIDER_ERROR') {
    return { kind: 'PROVIDER_ERROR', error: agentOutcome.error };
  }
  if (agentOutcome.kind === 'MALFORMED') {
    return { kind: 'MALFORMED', error: agentOutcome.error };
  }
  if (agentOutcome.kind === 'UNGROUNDED') {
    return { kind: 'UNGROUNDED', proposal: agentOutcome.proposal, match: agentOutcome.match };
  }

  // agentOutcome.kind === 'PROPOSAL' from here on.
  const { proposal, match } = agentOutcome;

  if (proposal.strategy === 'NONE') {
    return { kind: 'NO_RECOMMENDATION', proposal };
  }

  try {
    const offer = await createOfferFromProposal(input, proposal, match.matchedCandidate);
    return { kind: 'OFFER_CREATED', offer, proposal, match };
  } catch (error) {
    if (error instanceof OfferValidationError) {
      return { kind: 'VALIDATION_FAILED', proposal, validation: error.validation };
    }
    // An UngroundedOfferAttemptError here would mean proposeCommercialDecision
    // and createOfferFromProposal disagree about what "grounded" means —
    // both derive it from the same productSetMatches (candidate-matcher.service.ts),
    // so this should be unreachable. Not swallowed: a real bug here must surface.
    throw error;
  }
}
