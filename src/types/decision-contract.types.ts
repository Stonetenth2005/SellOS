import { Types } from 'mongoose';
import { BusinessObjective, Strategy } from '../models/shared/enums';

/**
 * Types for the Decision Contract boundary between the future AI proposal
 * layer and the deterministic backend — see docs/decision-contract.md.
 * `productId` stays a Types.ObjectId throughout: no controller/route exists
 * yet, so JSON-boundary string<->ObjectId conversion is a future concern.
 */

export interface DecisionProductInventory {
  quantity: number;
  trackInventory: boolean;
  lowStockThreshold?: number;
}

/**
 * A product resolved into the decision context — one entry per requested
 * item plus its complementary/substitute products, deduplicated. This is a
 * flat lookup list, not a deeply-nested tree: `complementaryProducts`/
 * `substituteProducts` are plain id references (mirroring Product's own
 * schema shape) that resolve against this same flat list, which is what
 * keeps mutually-complementary products from requiring infinite nesting.
 * (Clarifies docs/decision-contract.md §3.1's "resolved" wording — see
 * that file's changelog note.)
 */
export interface DecisionProduct {
  productId: Types.ObjectId;
  name: string;
  category: string;
  attributes: Record<string, unknown>;
  price: number; // integer minor units — live Product.price at input-assembly time
  cost: number; // integer minor units — live Product.cost at input-assembly time
  isActive: boolean;
  inventory: DecisionProductInventory;
  complementaryProducts: Types.ObjectId[];
  substituteProducts: Types.ObjectId[];
}

export interface DecisionPolicy {
  policyId: Types.ObjectId; // the resolved MerchantPolicy document's own _id — needed to persist Offer.policyId
  maxDiscountPercentage: number;
  minMarginPercentage: number;
  maxBundleSize: number;
  maxOfferAmount: number; // integer minor units
  maxTransactionValue: number; // integer minor units
  allowedStrategies: Strategy[];
  requiresCustomerApproval: boolean;
}

export interface DecisionCustomer {
  customerId: Types.ObjectId;
  displayName?: string;
  stats?: {
    totalOrders?: number;
    totalSpend?: number;
    firstOrderAt?: Date;
    lastOrderAt?: Date;
  };
  isRepeatCustomer: boolean; // derived
  recentPurchaseHistory?: Types.ObjectId[]; // derived — recently purchased product ids, computed on demand
}

export interface DecisionInput {
  merchantId: Types.ObjectId;
  merchant: {
    businessObjective: BusinessObjective;
    currency: string;
  };
  policy: DecisionPolicy;
  customer?: DecisionCustomer;
  requestedItems: Array<{ productId: Types.ObjectId; quantity: number }>;
  products: DecisionProduct[];
}

export interface AgentProposalLineItem {
  productId: Types.ObjectId;
  quantity: number;
}

/** Advisory only — never trusted for pass/fail or persisted verbatim. */
export interface AgentEstimate {
  expectedRevenue?: number;
  expectedMarginAmount?: number;
  expectedMarginPercent?: number;
}

export interface AgentProposal {
  strategy: Strategy;
  lineItems: AgentProposalLineItem[]; // empty iff strategy === 'NONE'
  proposedDiscountPercentage?: number; // advisory only
  agentEstimate?: AgentEstimate; // advisory only
  explanation: string;
}

export type PolicyViolationRule =
  | 'NO_ACTIVE_POLICY'
  | 'STRATEGY_NOT_ALLOWED'
  | 'MAX_DISCOUNT_PERCENTAGE'
  | 'MIN_MARGIN_PERCENTAGE'
  | 'MAX_BUNDLE_SIZE'
  | 'MAX_OFFER_AMOUNT'
  | 'MAX_TRANSACTION_VALUE'
  | 'INSUFFICIENT_INVENTORY'
  | 'INVALID_LINE_ITEM';

export interface PolicyViolation {
  rule: PolicyViolationRule;
  message: string;
  observed: number | string;
  limit?: number | string;
}

export interface CalculatedEconomics {
  originalAmount: number; // integer minor units
  discountAmount: number; // integer minor units
  finalAmount: number; // integer minor units
  discountPercentage: number;
  expectedMarginAmount: number; // integer minor units, may be negative
  expectedMarginPercent: number; // may be negative
}

export interface CommercialDecisionValidation {
  passed: boolean;
  violations: PolicyViolation[];
  checkedAt: Date;
  calculated: CalculatedEconomics;
}

// --- Candidate Generator (docs/decision-contract.md §11) --------------------

export interface CandidateLineItem {
  productId: Types.ObjectId;
  quantity: number;
}

/** How a candidate's newly-introduced product(s) relate to its source product(s). */
export type CandidateRelationship = 'COMPLEMENTARY' | 'SUBSTITUTE';

/**
 * A plausible commercial option discovered deterministically from
 * DecisionInput's product-relationship graph. NOT a recommendation (that's
 * AgentProposal) and NOT authoritatively priced/validated (that's
 * CommercialDecisionValidation) — see docs/decision-contract.md §11 for the
 * full Candidate vs. AgentProposal vs. Validation vs. Offer distinction.
 */
export interface CommercialCandidate {
  strategy: Strategy;
  lineItems: CandidateLineItem[]; // productId/quantity only — no price/cost/margin (§11: never a second source of monetary truth)
  sourceProductIds: Types.ObjectId[]; // the requested product(s) this candidate is grounded in
  candidateProductIds: Types.ObjectId[]; // newly-introduced product(s); empty for DIRECT/DISCOUNT
  relationship?: CandidateRelationship; // how candidateProductIds relate to sourceProductIds; absent when none introduced
  reason: string; // short, deterministic, template-generated context — not LLM prose
  /**
   * DISCOUNT candidates only: the merchant's own policy.maxDiscountPercentage,
   * surfaced as an informational ceiling — never a recommended value. The
   * actual discount is the agent's choice, and decision-validator.service.ts
   * remains the sole authority on whether it's acceptable.
   */
  discountCeilingPercentage?: number;
}

// --- Candidate Matcher (docs/decision-contract.md §13.4) --------------------
// Grounds an AgentProposal against generateCommercialCandidates' output for
// the same DecisionInput before the proposal is allowed to reach
// decision-validator.service.ts. A proposal matches iff its strategy and its
// line items' productId SET (never quantities, never
// proposedDiscountPercentage) equal exactly one generated candidate's
// strategy and productId set. strategy === 'NONE' always matches without a
// candidate (NONE is never generated — §11.3). Not implemented yet — see
// docs/decision-contract.md §13.4 for where this will live.

/**
 * Kept as a single-value literal (not a bare boolean) so it stays a stable
 * discriminant for logging/future extension, mirroring PolicyViolationRule's
 * style — an unknown/hallucinated product and a real-but-wrong pairing both
 * collapse to this one case today.
 */
export type CandidateMatchFailureReason = 'UNGROUNDED_PROPOSAL';

export interface CandidateMatchResult {
  matched: boolean;
  matchedCandidate?: CommercialCandidate; // present iff matched && proposal.strategy !== 'NONE'
  reason?: CandidateMatchFailureReason; // present iff matched === false
  message?: string; // present iff matched === false — human-readable, mirrors PolicyViolation.message
}
