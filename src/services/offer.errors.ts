import { AgentProposal, CommercialDecisionValidation } from '../types/decision-contract.types';

/**
 * Thrown when a CommercialCandidate fails decision-validator.service.ts's
 * check — no Offer is persisted in this case. Carries the full
 * CommercialDecisionValidation so callers can inspect exactly which rule(s)
 * failed, what was observed, and what the policy allowed.
 */
export class OfferValidationError extends Error {
  readonly validation: CommercialDecisionValidation;

  constructor(validation: CommercialDecisionValidation) {
    super(
      `Commercial decision failed validation: ${validation.violations
        .map((v) => `${v.rule} (${v.message})`)
        .join('; ')}`,
    );
    this.name = 'OfferValidationError';
    this.validation = validation;
  }
}

/**
 * Thrown by createOfferFromProposal (docs/decision-contract.md §13's Stage B)
 * when a proposal is refused BEFORE validation ever runs — either because
 * `strategy === 'NONE'` (an intentional no-recommendation, never offerable)
 * or because no matchedCandidate was supplied that actually grounds the
 * proposal's strategy + product set. Distinct from OfferValidationError on
 * purpose: "ungrounded" and "invalid" are different questions (§13's
 * "Important distinction") — this error means grounding was never
 * established, so the deterministic validator was never even consulted.
 */
export class UngroundedOfferAttemptError extends Error {
  readonly proposal: AgentProposal;

  constructor(proposal: AgentProposal, reason: string) {
    super(`Refusing to create an Offer for an ungrounded proposal (strategy: ${proposal.strategy}): ${reason}`);
    this.name = 'UngroundedOfferAttemptError';
    this.proposal = proposal;
  }
}
