import { STRATEGIES } from '../models/shared/enums';
import { CandidateLineItem, CommercialCandidate, DecisionInput, DecisionProduct } from '../types/decision-contract.types';

function idKey(id: { toString(): string }): string {
  return id.toString();
}

// Same low-stock-is-not-a-violation distinction established in
// decision-validator.service.ts: only genuine insufficiency excludes a
// candidate; a product below lowStockThreshold but still in stock is fine.
function isSufficientlyStocked(product: DecisionProduct, quantity: number): boolean {
  return !product.inventory.trackInventory || product.inventory.quantity >= quantity;
}

function isSellable(product: DecisionProduct, quantity: number): boolean {
  return product.isActive && isSufficientlyStocked(product, quantity);
}

/**
 * Resolves every DecisionInput.requestedItems entry against the product
 * context, returning line items only if every single one is sellable at its
 * requested quantity — used by DIRECT and DISCOUNT, which both mean "buy
 * exactly what was requested" (with or without a discount) and so both
 * require the whole request to be fulfillable as-is.
 */
function resolveRequestedLineItemsIfAllSellable(
  input: DecisionInput,
  productsById: Map<string, DecisionProduct>,
): CandidateLineItem[] | null {
  const lineItems: CandidateLineItem[] = [];

  for (const requested of input.requestedItems) {
    const product = productsById.get(idKey(requested.productId));
    if (!product || !isSellable(product, requested.quantity)) {
      return null;
    }
    lineItems.push({ productId: requested.productId, quantity: requested.quantity });
  }

  return lineItems.length > 0 ? lineItems : null;
}

function generateDirectCandidates(
  input: DecisionInput,
  productsById: Map<string, DecisionProduct>,
): CommercialCandidate[] {
  const lineItems = resolveRequestedLineItemsIfAllSellable(input, productsById);
  if (!lineItems) {
    return [];
  }

  return [
    {
      strategy: 'DIRECT',
      lineItems,
      sourceProductIds: lineItems.map((li) => li.productId),
      candidateProductIds: [],
      reason: 'Purchase the requested product(s) as-is, with no modification.',
    },
  ];
}

// For each requested product, for each of its complementaryProducts (in the
// order Product itself stores them — deterministic, no invented ranking),
// generate one CROSS_SELL candidate pairing the requested item with that one
// complementary product. Only the existing complementaryProducts
// relationship is used — no category/price/attribute-based inference.
function generateCrossSellCandidates(
  input: DecisionInput,
  productsById: Map<string, DecisionProduct>,
): CommercialCandidate[] {
  const candidates: CommercialCandidate[] = [];
  const seen = new Set<string>();

  for (const requested of input.requestedItems) {
    const sourceProduct = productsById.get(idKey(requested.productId));
    if (!sourceProduct) {
      continue;
    }

    for (const complementaryId of sourceProduct.complementaryProducts) {
      if (idKey(complementaryId) === idKey(requested.productId)) {
        continue; // never cross-sell a product to itself
      }

      const complementaryProduct = productsById.get(idKey(complementaryId));
      if (!complementaryProduct || !isSellable(complementaryProduct, 1)) {
        continue;
      }

      const key = `${idKey(requested.productId)}:${idKey(complementaryId)}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);

      candidates.push({
        strategy: 'CROSS_SELL',
        lineItems: [
          { productId: requested.productId, quantity: requested.quantity },
          { productId: complementaryId, quantity: 1 },
        ],
        sourceProductIds: [requested.productId],
        candidateProductIds: [complementaryId],
        relationship: 'COMPLEMENTARY',
        reason: `${complementaryProduct.name} is a complementary product for ${sourceProduct.name}.`,
      });
    }
  }

  return candidates;
}

// For each requested product, for each of its substituteProducts, generate
// one SUBSTITUTE candidate. The substitute mirrors the requested quantity
// (it fills the same slot the requested product would have), not a fixed
// baseline of 1 — see docs/decision-contract.md §11 for this choice.
function generateSubstituteCandidates(
  input: DecisionInput,
  productsById: Map<string, DecisionProduct>,
): CommercialCandidate[] {
  const candidates: CommercialCandidate[] = [];
  const seen = new Set<string>();

  for (const requested of input.requestedItems) {
    const sourceProduct = productsById.get(idKey(requested.productId));
    if (!sourceProduct) {
      continue;
    }

    for (const substituteId of sourceProduct.substituteProducts) {
      if (idKey(substituteId) === idKey(requested.productId)) {
        continue; // never substitute a product with itself
      }

      const substituteProduct = productsById.get(idKey(substituteId));
      if (!substituteProduct || !isSellable(substituteProduct, requested.quantity)) {
        continue;
      }

      const key = `${idKey(requested.productId)}:${idKey(substituteId)}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);

      candidates.push({
        strategy: 'SUBSTITUTE',
        lineItems: [{ productId: substituteId, quantity: requested.quantity }],
        sourceProductIds: [requested.productId],
        candidateProductIds: [substituteId],
        relationship: 'SUBSTITUTE',
        reason: `${substituteProduct.name} is a substitute for ${sourceProduct.name}.`,
      });
    }
  }

  return candidates;
}

// The only product-relationship data available is complementaryProducts —
// there is no separate "bundle" relationship in the schema — so a BUNDLE
// candidate is built from the same edges as CROSS_SELL, just grouping
// multiple complementary products with the requested one instead of pairing
// one at a time. This is the simplest deterministic, relationship-grounded
// construction available; see docs/decision-contract.md §11.
function generateBundleCandidates(
  input: DecisionInput,
  productsById: Map<string, DecisionProduct>,
): CommercialCandidate[] {
  const maxBundleSize = input.policy.maxBundleSize;
  if (maxBundleSize < 2) {
    return []; // a bundle needs the requested item plus at least one more
  }

  const candidates: CommercialCandidate[] = [];
  const seen = new Set<string>();

  for (const requested of input.requestedItems) {
    const sourceProduct = productsById.get(idKey(requested.productId));
    if (!sourceProduct) {
      continue;
    }

    const bundlePartners: DecisionProduct[] = [];
    for (const complementaryId of sourceProduct.complementaryProducts) {
      if (bundlePartners.length >= maxBundleSize - 1) {
        break; // stay within maxBundleSize (requested product takes one slot)
      }
      if (idKey(complementaryId) === idKey(requested.productId)) {
        continue;
      }
      if (bundlePartners.some((p) => idKey(p.productId) === idKey(complementaryId))) {
        continue; // no duplicate products within the same bundle
      }

      const complementaryProduct = productsById.get(idKey(complementaryId));
      if (!complementaryProduct || !isSellable(complementaryProduct, 1)) {
        continue;
      }

      bundlePartners.push(complementaryProduct);
    }

    if (bundlePartners.length === 0) {
      continue; // nothing to bundle with — not a bundle
    }

    const key = [requested.productId, ...bundlePartners.map((p) => p.productId)]
      .map(idKey)
      .sort()
      .join(',');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    candidates.push({
      strategy: 'BUNDLE',
      lineItems: [
        { productId: requested.productId, quantity: requested.quantity },
        ...bundlePartners.map((p) => ({ productId: p.productId, quantity: 1 })),
      ],
      sourceProductIds: [requested.productId],
      candidateProductIds: bundlePartners.map((p) => p.productId),
      relationship: 'COMPLEMENTARY',
      reason: `Bundle of ${sourceProduct.name} with ${bundlePartners.length} complementary product(s): ${bundlePartners
        .map((p) => p.name)
        .join(', ')}.`,
    });
  }

  return candidates;
}

// A discount is only worth surfacing as a candidate strategy at all if the
// merchant's own policy allows any discount whatsoever; the actual
// percentage is never decided here (see discountCeilingPercentage on
// CommercialCandidate) — decision-validator.service.ts is the sole
// authority on whether a chosen percentage is acceptable.
function generateDiscountCandidates(
  input: DecisionInput,
  productsById: Map<string, DecisionProduct>,
): CommercialCandidate[] {
  if (input.policy.maxDiscountPercentage <= 0) {
    return [];
  }

  const lineItems = resolveRequestedLineItemsIfAllSellable(input, productsById);
  if (!lineItems) {
    return [];
  }

  return [
    {
      strategy: 'DISCOUNT',
      lineItems,
      sourceProductIds: lineItems.map((li) => li.productId),
      candidateProductIds: [],
      reason:
        "Discounting the requested product(s) is a policy-permitted strategy; the actual percentage is the agent's proposal and the validator's decision, not this generator's.",
      discountCeilingPercentage: input.policy.maxDiscountPercentage,
    },
  ];
}

/**
 * Deterministically discovers plausible commercial candidates from
 * DecisionInput's requested items and stored product relationships. Pure,
 * synchronous, side-effect free, and makes no database calls — all data
 * comes from the already-assembled DecisionInput. See
 * docs/decision-contract.md §11 for the full rules, ordering, and the
 * assumptions made where the contract didn't specify behavior.
 *
 * Never computes authoritative pricing/margin (decision-validator.service.ts
 * remains the sole source of monetary truth) and never invents a specific
 * discount percentage or a product relationship the catalog doesn't already
 * declare. NONE is never generated — see docs/decision-contract.md §11.
 *
 * Deterministic ordering: strategies are emitted in `STRATEGIES` enum order
 * (`DIRECT, CROSS_SELL, BUNDLE, SUBSTITUTE, DISCOUNT` — NONE never appears);
 * within each strategy, candidates follow `requestedItems`' order, and
 * within a requested item, its own `complementaryProducts`/
 * `substituteProducts` array order — no sorting or ranking is invented.
 */
export function generateCommercialCandidates(input: DecisionInput): CommercialCandidate[] {
  const productsById = new Map<string, DecisionProduct>(input.products.map((p) => [idKey(p.productId), p]));
  const candidates: CommercialCandidate[] = [];

  for (const strategy of STRATEGIES) {
    switch (strategy) {
      case 'DIRECT':
        candidates.push(...generateDirectCandidates(input, productsById));
        break;
      case 'CROSS_SELL':
        candidates.push(...generateCrossSellCandidates(input, productsById));
        break;
      case 'BUNDLE':
        candidates.push(...generateBundleCandidates(input, productsById));
        break;
      case 'SUBSTITUTE':
        candidates.push(...generateSubstituteCandidates(input, productsById));
        break;
      case 'DISCOUNT':
        candidates.push(...generateDiscountCandidates(input, productsById));
        break;
      case 'NONE':
        // Intentionally never generated — see docs/decision-contract.md §11.
        break;
    }
  }

  return candidates;
}
