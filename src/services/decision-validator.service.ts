import {
  AgentProposal,
  CalculatedEconomics,
  CommercialDecisionValidation,
  DecisionInput,
  DecisionProduct,
  PolicyViolation,
} from '../types/decision-contract.types';

// 6 decimal places is enough to absorb floating-point division noise (e.g.
// 2/3 * 100) without losing any intended precision from realistic policy
// percentages (5, 20, 23.5, ...). Only percentage fields are rounded this
// way — amount fields are integers throughout and never need it.
const PERCENTAGE_PRECISION = 1e6;

function roundPercent(value: number): number {
  return Math.round(value * PERCENTAGE_PRECISION) / PERCENTAGE_PRECISION;
}

function idKey(id: { toString(): string }): string {
  return id.toString();
}

interface ResolvedLineItem {
  product: DecisionProduct;
  quantity: number;
}

/**
 * The authority for commercial correctness. Takes an untrusted AgentProposal
 * plus the already-assembled DecisionInput and independently recomputes every
 * amount/margin/limit — see docs/decision-contract.md §5. The proposal's
 * `proposedDiscountPercentage`/`agentEstimate` are read only as advisory
 * hints (the discount percentage seeds the backend's own calculation;
 * `agentEstimate` is never read at all here) and never determine pass/fail.
 *
 * Deterministic: the same (input, proposal) pair always produces the same
 * `violations`/`calculated`/`passed` (only `checkedAt` varies).
 */
export function validateCommercialDecision(input: DecisionInput, proposal: AgentProposal): CommercialDecisionValidation {
  const violations: PolicyViolation[] = [];
  const productsById = new Map<string, DecisionProduct>(input.products.map((p) => [idKey(p.productId), p]));

  validateLineItemArity(proposal, violations);
  validateStrategyAllowed(proposal, input, violations);
  validateBundleSize(proposal, input, violations);

  const resolvedItems = resolveLineItems(proposal, productsById, violations);
  const calculated = calculateEconomics(resolvedItems, proposal);

  // Economic policy limits are about the offer's economics — with no
  // resolvable line item (a NONE proposal, or one where every item failed
  // resolution above) there is no economic action to hold against a
  // discount/margin/amount ceiling, so these checks are skipped rather than
  // manufacturing a spurious violation against all-zero economics.
  if (resolvedItems.length > 0) {
    validateDiscountPercentage(calculated, input, violations);
    validateMinMargin(calculated, input, violations);
    validateMaxOfferAmount(calculated, input, violations);
    validateMaxTransactionValue(calculated, input, violations);
  }

  return {
    passed: violations.length === 0,
    violations,
    checkedAt: new Date(),
    calculated,
  };
}

// --- Structural: strategy/line-item arity ----------------------------------
// Directly enforces the shape docs/decision-contract.md §4 documents
// ("empty iff strategy === 'NONE'") — not an invented commercial rule.
function validateLineItemArity(proposal: AgentProposal, violations: PolicyViolation[]): void {
  if (proposal.strategy === 'NONE' && proposal.lineItems.length > 0) {
    violations.push({
      rule: 'INVALID_LINE_ITEM',
      message: 'A NONE proposal must not include any line items.',
      observed: proposal.lineItems.length,
      limit: 0,
    });
  }
  if (proposal.strategy !== 'NONE' && proposal.lineItems.length === 0) {
    violations.push({
      rule: 'INVALID_LINE_ITEM',
      message: `A ${proposal.strategy} proposal must include at least one line item.`,
      observed: 0,
      limit: 1,
    });
  }
}

function validateStrategyAllowed(proposal: AgentProposal, input: DecisionInput, violations: PolicyViolation[]): void {
  if (!input.policy.allowedStrategies.includes(proposal.strategy)) {
    violations.push({
      rule: 'STRATEGY_NOT_ALLOWED',
      message: `Strategy ${proposal.strategy} is not in the merchant's allowed strategies (${input.policy.allowedStrategies.join(', ')}).`,
      observed: proposal.strategy,
      limit: input.policy.allowedStrategies.join(', '),
    });
  }
}

// Per docs/decision-contract.md §5.1: maxBundleSize only applies to BUNDLE.
function validateBundleSize(proposal: AgentProposal, input: DecisionInput, violations: PolicyViolation[]): void {
  if (proposal.strategy === 'BUNDLE' && proposal.lineItems.length > input.policy.maxBundleSize) {
    violations.push({
      rule: 'MAX_BUNDLE_SIZE',
      message: `Bundle contains ${proposal.lineItems.length} line item(s), exceeding the merchant policy maximum of ${input.policy.maxBundleSize}.`,
      observed: proposal.lineItems.length,
      limit: input.policy.maxBundleSize,
    });
  }
}

/**
 * Resolves each proposed line item against the backend-known product context
 * only — price/cost/inventory always come from `DecisionInput.products`,
 * never from anything the agent supplied (the AgentProposal type doesn't
 * even have price/cost fields). Unresolvable items (unknown product, invalid
 * quantity, inactive product) are excluded from pricing since there is no
 * safe data to price them with; an insufficient-inventory item is still
 * priced so `calculated` reflects what the proposal would have cost.
 */
function resolveLineItems(
  proposal: AgentProposal,
  productsById: Map<string, DecisionProduct>,
  violations: PolicyViolation[],
): ResolvedLineItem[] {
  const resolved: ResolvedLineItem[] = [];

  for (const lineItem of proposal.lineItems) {
    const product = productsById.get(idKey(lineItem.productId));

    if (!product) {
      violations.push({
        rule: 'INVALID_LINE_ITEM',
        message: `Product ${idKey(lineItem.productId)} is not part of the resolved decision input context.`,
        observed: idKey(lineItem.productId),
      });
      continue;
    }

    if (!Number.isInteger(lineItem.quantity) || lineItem.quantity <= 0) {
      violations.push({
        rule: 'INVALID_LINE_ITEM',
        message: `Quantity for product ${product.name} must be a positive integer.`,
        observed: lineItem.quantity,
        limit: 1,
      });
      continue;
    }

    if (!product.isActive) {
      violations.push({
        rule: 'INVALID_LINE_ITEM',
        message: `Product ${product.name} is not active and cannot be sold.`,
        observed: 'isActive: false',
      });
      continue;
    }

    // Hard reject only on genuine insufficiency, not low stock — a low-stock
    // flag is decision context (docs/decision-contract.md §3.3/§8), not a
    // policy violation, per this milestone's explicit instruction.
    if (product.inventory.trackInventory && lineItem.quantity > product.inventory.quantity) {
      violations.push({
        rule: 'INSUFFICIENT_INVENTORY',
        message: `Requested quantity ${lineItem.quantity} for ${product.name} exceeds available inventory of ${product.inventory.quantity}.`,
        observed: lineItem.quantity,
        limit: product.inventory.quantity,
      });
    }

    resolved.push({ product, quantity: lineItem.quantity });
  }

  return resolved;
}

/**
 * All economics computed here — never from `proposal.agentEstimate` or any
 * agent-supplied price/cost. Amounts stay integer minor units throughout;
 * only the percentage fields go through floating-point division, and those
 * are rounded via roundPercent to remove binary floating-point noise.
 */
function calculateEconomics(resolvedItems: ResolvedLineItem[], proposal: AgentProposal): CalculatedEconomics {
  const originalAmount = resolvedItems.reduce((sum, { product, quantity }) => sum + product.price * quantity, 0);
  const totalCost = resolvedItems.reduce((sum, { product, quantity }) => sum + product.cost * quantity, 0);

  // Negative or absent proposed discounts are normalized to 0 rather than
  // treated as a policy violation — a "negative discount" isn't a documented
  // rule, just a nonsensical hint to ignore.
  const requestedDiscountPercentage = Math.max(0, proposal.proposedDiscountPercentage ?? 0);
  const discountAmount = Math.min(originalAmount, Math.round((originalAmount * requestedDiscountPercentage) / 100));
  const finalAmount = originalAmount - discountAmount;
  const discountPercentage = originalAmount === 0 ? 0 : roundPercent((discountAmount / originalAmount) * 100);

  // Margin amount is exact integer arithmetic (no rounding needed) and may
  // legitimately be negative — a loss-making proposal is valid data, not an
  // error, matching Offer.expectedMarginAmount's existing convention.
  const expectedMarginAmount = finalAmount - totalCost;
  const expectedMarginPercent = finalAmount === 0 ? 0 : roundPercent((expectedMarginAmount / finalAmount) * 100);

  return {
    originalAmount,
    discountAmount,
    finalAmount,
    discountPercentage,
    expectedMarginAmount,
    expectedMarginPercent,
  };
}

function validateDiscountPercentage(
  calculated: CalculatedEconomics,
  input: DecisionInput,
  violations: PolicyViolation[],
): void {
  if (calculated.discountPercentage > input.policy.maxDiscountPercentage) {
    violations.push({
      rule: 'MAX_DISCOUNT_PERCENTAGE',
      message: `Requested discount ${calculated.discountPercentage}% exceeds merchant policy maximum of ${input.policy.maxDiscountPercentage}%.`,
      observed: calculated.discountPercentage,
      limit: input.policy.maxDiscountPercentage,
    });
  }
}

function validateMinMargin(calculated: CalculatedEconomics, input: DecisionInput, violations: PolicyViolation[]): void {
  if (calculated.expectedMarginPercent < input.policy.minMarginPercentage) {
    violations.push({
      rule: 'MIN_MARGIN_PERCENTAGE',
      message: `Expected margin ${calculated.expectedMarginPercent}% is below the merchant policy minimum of ${input.policy.minMarginPercentage}%.`,
      observed: calculated.expectedMarginPercent,
      limit: input.policy.minMarginPercentage,
    });
  }
}

function validateMaxOfferAmount(calculated: CalculatedEconomics, input: DecisionInput, violations: PolicyViolation[]): void {
  if (calculated.finalAmount > input.policy.maxOfferAmount) {
    violations.push({
      rule: 'MAX_OFFER_AMOUNT',
      message: `Final offer amount ${calculated.finalAmount} exceeds merchant policy maximum offer amount of ${input.policy.maxOfferAmount}.`,
      observed: calculated.finalAmount,
      limit: input.policy.maxOfferAmount,
    });
  }
}

// See docs/decision-contract.md §5.1: today one Offer converts to exactly one
// Order (docs/data-model.md §3.6's unique offerId index), so until
// multi-offer-per-order bundling exists, maxTransactionValue is checked
// against the same finalAmount as maxOfferAmount — flagged, not invented.
function validateMaxTransactionValue(
  calculated: CalculatedEconomics,
  input: DecisionInput,
  violations: PolicyViolation[],
): void {
  if (calculated.finalAmount > input.policy.maxTransactionValue) {
    violations.push({
      rule: 'MAX_TRANSACTION_VALUE',
      message: `Final offer amount ${calculated.finalAmount} exceeds merchant policy maximum transaction value of ${input.policy.maxTransactionValue}.`,
      observed: calculated.finalAmount,
      limit: input.policy.maxTransactionValue,
    });
  }
}
