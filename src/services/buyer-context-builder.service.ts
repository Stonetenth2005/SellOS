import { CommercialCandidate, DecisionInput, DecisionProduct } from '../types/decision-contract.types';
import { BuyerIntent } from '../types/negotiation.types';
import {
  BuyerContextCandidate,
  BuyerContextProduct,
  BuyerNegotiationContext,
} from '../types/buyer-context.types';

function idKey(id: { toString(): string }): string {
  return id.toString();
}

function toBuyerContextProduct(product: DecisionProduct): BuyerContextProduct {
  return {
    productId: idKey(product.productId),
    name: product.name,
    category: product.category,
    attributes: product.attributes,
    price: product.price,
    isActive: product.isActive,
    inventory: {
      quantity: product.inventory.quantity,
      trackInventory: product.inventory.trackInventory,
      lowStockThreshold: product.inventory.lowStockThreshold,
    },
  };
}

function toBuyerContextCandidate(candidate: CommercialCandidate): BuyerContextCandidate {
  return {
    strategy: candidate.strategy,
    lineItems: candidate.lineItems.map((li) => ({ productId: idKey(li.productId), quantity: li.quantity })),
    relationship: candidate.relationship,
    reason: candidate.reason,
  };
}

/**
 * Builds the Buyer Agent's projection — deliberately asymmetric to
 * buildAgentDecisionContext (agent-context-builder.service.ts), not a
 * variant of it. See docs/decision-contract.md §19.5. Pure, synchronous,
 * does no I/O, does not mutate either argument — same style as every other
 * context builder in this contract.
 *
 * Excludes: product cost/currentMarginPercent, policy.* entirely, and
 * candidates' discountCeilingPercentage — all merchant-private. Includes:
 * customer-facing product fields, the same relationship-grounded candidates
 * (sanitized), and the buyer's own maxTotalAmount — never shown to the
 * merchant (buildAgentDecisionContext has no buyerIntent parameter at all).
 */
export function buildBuyerNegotiationContext(
  input: DecisionInput,
  candidates: CommercialCandidate[],
  buyerIntent: BuyerIntent,
): BuyerNegotiationContext {
  return {
    merchant: { currency: input.merchant.currency },
    requestedItems: input.requestedItems.map((item) => ({
      productId: idKey(item.productId),
      quantity: item.quantity,
    })),
    products: input.products.map(toBuyerContextProduct),
    candidates: candidates.map(toBuyerContextCandidate),
    maxTotalAmount: buyerIntent.maxTotalAmount,
  };
}
