import {
  AgentProposal,
  CandidateMatchResult,
  CommercialDecisionValidation,
} from './decision-contract.types';
import { OfferDocument } from '../models/offer.model';

/**
 * Explicit, caller-supplied buyer intent — see docs/decision-contract.md
 * §19.2. `requestedItems`/`customerId` are NOT duplicated here; they already
 * exist on `DecisionInput`/the assembly params, assembled exactly as
 * `/decisions` already does. `maxTotalAmount` is the one genuinely new piece
 * of information a negotiation needs — the buyer's stated ceiling, integer
 * minor units. The Buyer Agent never invents or exceeds this; it is also
 * independently re-enforced by the backend after negotiation concludes
 * (§19.4), never trusted from the agent's own claim of compliance.
 */
export interface BuyerIntent {
  maxTotalAmount: number;
}

export interface NegotiationOptions {
  /** Default 6 — merchant opens, turns alternate MERCHANT/BUYER. */
  maxTurns?: number;
  /** Default 60000 — wraps each individual provider.complete() call. */
  perTurnTimeoutMs?: number;
  /** Default 180000 — wraps the entire negotiation; independent of perTurnTimeoutMs. */
  totalTimeoutMs?: number;
}

export type NegotiationActor = 'MERCHANT' | 'BUYER';
export type NegotiationTurnAction = 'PROPOSE' | 'ACCEPT' | 'WALK_AWAY';

/**
 * One turn in the negotiation — reuses AgentProposal unmodified for the
 * embedded commercial proposal (§19.3). `proposal` is present iff
 * `action === 'PROPOSE'`.
 */
export interface NegotiationTurn {
  actor: NegotiationActor;
  action: NegotiationTurnAction;
  proposal?: AgentProposal;
  message: string;
}

/**
 * The result of the bounded turn loop itself — see
 * docs/decision-contract.md §19.3. Every outcome carries the transcript so
 * far. Grounded (AGREED) is NOT the same as valid/affordable — see
 * NegotiatedPipelineOutcome, which adds the two deterministic gates that run
 * after AGREED.
 */
export type NegotiationOutcome =
  | { kind: 'AGREED'; proposal: AgentProposal; match: CandidateMatchResult; transcript: NegotiationTurn[] }
  | { kind: 'NO_AGREEMENT'; transcript: NegotiationTurn[] }
  | { kind: 'UNGROUNDED'; proposal: AgentProposal; match: CandidateMatchResult; transcript: NegotiationTurn[] }
  | { kind: 'MALFORMED'; error: string; transcript: NegotiationTurn[] }
  | { kind: 'PROVIDER_ERROR'; error: string; transcript: NegotiationTurn[] }
  | { kind: 'NEGOTIATION_TIMEOUT'; transcript: NegotiationTurn[] };

/**
 * negotiateCommercialDecision's AGREED outcome, extended with the two
 * deterministic gates that run once negotiation concludes (§19.4):
 * validateCommercialDecision (unchanged) and the new buyer-budget check,
 * using ONLY validation.calculated.finalAmount — never an agent estimate.
 */
export type NegotiatedPipelineOutcome =
  | { kind: 'OFFER_CREATED'; offer: OfferDocument; proposal: AgentProposal; match: CandidateMatchResult; transcript: NegotiationTurn[] }
  | { kind: 'NO_AGREEMENT'; transcript: NegotiationTurn[] }
  | { kind: 'UNGROUNDED'; proposal: AgentProposal; match: CandidateMatchResult; transcript: NegotiationTurn[] }
  | { kind: 'VALIDATION_FAILED'; proposal: AgentProposal; validation: CommercialDecisionValidation; transcript: NegotiationTurn[] }
  | { kind: 'BUDGET_EXCEEDED'; proposal: AgentProposal; validation: CommercialDecisionValidation; transcript: NegotiationTurn[] }
  | { kind: 'MALFORMED'; error: string; transcript: NegotiationTurn[] }
  | { kind: 'PROVIDER_ERROR'; error: string; transcript: NegotiationTurn[] }
  | { kind: 'NEGOTIATION_TIMEOUT'; transcript: NegotiationTurn[] };
