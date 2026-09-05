import { BusinessObjective, Strategy } from '../models/shared/enums';
import { CandidateRelationship } from './decision-contract.types';

/**
 * The Agent-facing projection of DecisionInput + CommercialCandidate[] — see
 * docs/decision-contract.md §13.2. This is the ONLY shape the LLM ever sees;
 * it never receives a raw DecisionInput/CommercialCandidate[]. Every id here
 * is a plain string (the JSON boundary this milestone resolves — see
 * decision-contract.types.ts's file header note on productId staying a
 * Types.ObjectId "until a controller/route exists"; the agent-context
 * builder is that boundary), fully decoupled from mongoose.
 *
 * Deliberately excludes, per §13.2's least-privilege rule (fields that exist
 * only for backend correlation/persistence, or that the agent never has to
 * reason about or echo back): merchantId, policy.policyId, customer.customerId,
 * product.cost, product.complementaryProducts/substituteProducts (redundant
 * once `candidates` already resolves the same relationships by name).
 */
export interface AgentContextInventory {
  quantity: number;
  trackInventory: boolean;
  lowStockThreshold?: number;
}

export interface AgentContextProduct {
  productId: string;
  name: string;
  category: string;
  attributes: Record<string, unknown>;
  price: number; // integer minor units — never cost
  isActive: boolean;
  inventory: AgentContextInventory;
  /** Derived: (price - cost) / price * 100 — see docs/decision-contract.md §3.3/§13.9.1. */
  currentMarginPercent: number;
  /** Derived: trackInventory && quantity <= lowStockThreshold. Informational only. */
  lowStock: boolean;
}

export interface AgentContextCandidateLineItem {
  productId: string;
  quantity: number;
}

export interface AgentContextCandidate {
  strategy: Strategy;
  lineItems: AgentContextCandidateLineItem[];
  relationship?: CandidateRelationship;
  reason: string;
  discountCeilingPercentage?: number;
}

export interface AgentContextPolicy {
  maxDiscountPercentage: number;
  minMarginPercentage: number;
  maxBundleSize: number;
  maxOfferAmount: number;
  maxTransactionValue: number;
  allowedStrategies: Strategy[];
  requiresCustomerApproval: boolean;
}

export interface AgentContextPurchaseHistoryItem {
  productId: string;
  name: string;
  category: string;
}

export interface AgentContextCustomer {
  displayName?: string;
  stats?: {
    totalOrders?: number;
    totalSpend?: number;
    firstOrderAt?: Date;
    lastOrderAt?: Date;
  };
  isRepeatCustomer: boolean;
  /**
   * Resolved to name/category summaries, never raw ids (§13.2 — a raw
   * ObjectId carries no reasoning value to an LLM). Best-effort: only ids
   * that resolve against DecisionInput.products are included — the builder
   * is pure/DB-free and DecisionInput.products is scoped to requested +
   * related products only, so most purchase-history ids will not resolve.
   * See docs/decision-contract.md §13's Stage A implementation notes.
   */
  recentPurchaseHistory?: AgentContextPurchaseHistoryItem[];
}

export interface AgentContextRequestedItem {
  productId: string;
  quantity: number;
}

export interface AgentDecisionContext {
  merchant: {
    businessObjective: BusinessObjective;
    currency: string;
  };
  policy: AgentContextPolicy;
  customer?: AgentContextCustomer;
  requestedItems: AgentContextRequestedItem[];
  products: AgentContextProduct[];
  candidates: AgentContextCandidate[];
}
