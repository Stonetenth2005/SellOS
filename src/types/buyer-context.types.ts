import { Strategy } from '../models/shared/enums';
import { CandidateRelationship } from './decision-contract.types';

/**
 * The Buyer Agent's projection — deliberately asymmetric to
 * AgentDecisionContext (agent-context.types.ts), not an extension of it.
 * See docs/decision-contract.md §19.5. Excludes everything merchant-private:
 * no `policy.*`, no product `cost`/`currentMarginPercent`, no
 * `discountCeilingPercentage` on candidates — a real customer never sees a
 * merchant's cost basis, margin, or internal discount authority. Includes
 * only what a real buyer already knows or is entitled to know: customer-facing
 * product info, the same relationship-grounded candidates (sanitized), and
 * its own stated budget.
 */
export interface BuyerContextInventory {
  quantity: number;
  trackInventory: boolean;
  lowStockThreshold?: number;
}

export interface BuyerContextProduct {
  productId: string;
  name: string;
  category: string;
  attributes: Record<string, unknown>;
  /** Customer-facing price — integer minor units. Never cost. */
  price: number;
  isActive: boolean;
  inventory: BuyerContextInventory;
}

export interface BuyerContextCandidateLineItem {
  productId: string;
  quantity: number;
}

export interface BuyerContextCandidate {
  strategy: Strategy;
  lineItems: BuyerContextCandidateLineItem[];
  relationship?: CandidateRelationship;
  reason: string;
  // No discountCeilingPercentage — a merchant-internal policy signal.
}

export interface BuyerContextRequestedItem {
  productId: string;
  quantity: number;
}

export interface BuyerNegotiationContext {
  merchant: {
    currency: string;
  };
  requestedItems: BuyerContextRequestedItem[];
  products: BuyerContextProduct[];
  candidates: BuyerContextCandidate[];
  /** The buyer's own stated ceiling — never shown to the merchant. */
  maxTotalAmount: number;
}
