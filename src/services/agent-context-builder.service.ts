import { CommercialCandidate, DecisionCustomer, DecisionInput, DecisionProduct } from '../types/decision-contract.types';
import {
  AgentContextCandidate,
  AgentContextCustomer,
  AgentContextProduct,
  AgentContextPurchaseHistoryItem,
  AgentDecisionContext,
} from '../types/agent-context.types';

function idKey(id: { toString(): string }): string {
  return id.toString();
}

// (price - cost) / price * 100 — mirrors docs/decision-contract.md §3.3's
// formula. Never divides by zero.
function currentMarginPercent(product: DecisionProduct): number {
  if (product.price === 0) {
    return 0;
  }
  return Math.round(((product.price - product.cost) / product.price) * 100 * 100) / 100;
}

// trackInventory && quantity <= lowStockThreshold — §3.3, unchanged.
// `quantity <= undefined` is always false, so an unset threshold naturally
// resolves to "not low stock" without a separate branch.
function isLowStock(product: DecisionProduct): boolean {
  return product.inventory.trackInventory && product.inventory.quantity <= (product.inventory.lowStockThreshold as number);
}

function toAgentContextProduct(product: DecisionProduct): AgentContextProduct {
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
    currentMarginPercent: currentMarginPercent(product),
    lowStock: isLowStock(product),
  };
}

function toAgentContextCandidate(candidate: CommercialCandidate): AgentContextCandidate {
  return {
    strategy: candidate.strategy,
    lineItems: candidate.lineItems.map((li) => ({ productId: idKey(li.productId), quantity: li.quantity })),
    relationship: candidate.relationship,
    reason: candidate.reason,
    discountCeilingPercentage: candidate.discountCeilingPercentage,
  };
}

// Best-effort: only ids that resolve against DecisionInput.products are
// included. DecisionInput.products is scoped to requested + related
// products only (§3.1), so most purchase-history ids will not resolve here
// — a raw, unresolvable id is dropped rather than passed through, since a
// raw ObjectId carries no reasoning value to an LLM (§13.2). See
// docs/decision-contract.md §13's Stage A implementation notes.
function resolvePurchaseHistory(
  recentPurchaseHistory: DecisionCustomer['recentPurchaseHistory'],
  productsById: Map<string, DecisionProduct>,
): AgentContextPurchaseHistoryItem[] | undefined {
  if (!recentPurchaseHistory) {
    return undefined;
  }
  const resolved: AgentContextPurchaseHistoryItem[] = [];
  for (const id of recentPurchaseHistory) {
    const product = productsById.get(idKey(id));
    if (product) {
      resolved.push({ productId: idKey(product.productId), name: product.name, category: product.category });
    }
  }
  return resolved;
}

function toAgentContextCustomer(
  customer: DecisionCustomer | undefined,
  productsById: Map<string, DecisionProduct>,
): AgentContextCustomer | undefined {
  if (!customer) {
    return undefined;
  }
  return {
    displayName: customer.displayName,
    stats: customer.stats,
    isRepeatCustomer: customer.isRepeatCustomer,
    recentPurchaseHistory: resolvePurchaseHistory(customer.recentPurchaseHistory, productsById),
  };
}

/**
 * Builds the Agent-facing projection of DecisionInput + CommercialCandidate[]
 * — see docs/decision-contract.md §13.2. Pure, synchronous, does no I/O and
 * does not mutate either argument (mirrors generateCommercialCandidates'/
 * validateCommercialDecision's style). This is the only shape ever sent to
 * the LLM — backend correlation keys (merchantId, policy.policyId,
 * customer.customerId), raw cost, and raw relationship edges
 * (complementaryProducts/substituteProducts, redundant once `candidates`
 * already resolves them) are excluded by construction.
 */
export function buildAgentDecisionContext(
  input: DecisionInput,
  candidates: CommercialCandidate[],
): AgentDecisionContext {
  const productsById = new Map<string, DecisionProduct>(input.products.map((p) => [idKey(p.productId), p]));

  return {
    merchant: {
      businessObjective: input.merchant.businessObjective,
      currency: input.merchant.currency,
    },
    policy: {
      maxDiscountPercentage: input.policy.maxDiscountPercentage,
      minMarginPercentage: input.policy.minMarginPercentage,
      maxBundleSize: input.policy.maxBundleSize,
      maxOfferAmount: input.policy.maxOfferAmount,
      maxTransactionValue: input.policy.maxTransactionValue,
      allowedStrategies: input.policy.allowedStrategies,
      requiresCustomerApproval: input.policy.requiresCustomerApproval,
    },
    customer: toAgentContextCustomer(input.customer, productsById),
    requestedItems: input.requestedItems.map((item) => ({
      productId: idKey(item.productId),
      quantity: item.quantity,
    })),
    products: input.products.map(toAgentContextProduct),
    candidates: candidates.map(toAgentContextCandidate),
  };
}
