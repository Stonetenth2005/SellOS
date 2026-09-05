import { Types } from 'mongoose';
import { Merchant } from '../models/merchant.model';
import { MerchantPolicy } from '../models/merchant-policy.model';
import { Product, ProductDocument } from '../models/product.model';

export interface FindBestMatchingProductParams {
  /** Trusted, server-derived — never accept this from a client request. */
  merchantId: Types.ObjectId;
  query: string;
  maxBudget: number;
  quantity: number;
  preferences: string[];
}

export interface FindBestMatchingProductAcrossMerchantsParams {
  query: string;
  maxBudget: number;
  quantity: number;
  preferences: string[];
}

export interface MatchedProduct {
  productId: Types.ObjectId;
  /** Which merchant this match belongs to — a discovery outcome, not something the caller chose. */
  merchantId: Types.ObjectId;
  name: string;
  price: number;
  /** Exposed so findBestMatchingProductAcrossMerchants can rank matches from different merchants with the SAME comparator, without recomputing them. */
  requiredDiscount: number;
  preferenceMatches: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isSufficientlyStocked(product: ProductDocument, quantity: number): boolean {
  return !product.inventory.trackInventory || product.inventory.quantity >= quantity;
}

function requiredDiscountPercent(price: number, maxBudget: number): number {
  return Math.max(0, ((price - maxBudget) / price) * 100);
}

function preferenceMatchCount(product: ProductDocument, preferences: string[]): number {
  const haystack = `${product.name} ${product.description}`.toLowerCase();
  return preferences.filter((preference) => haystack.includes(preference.toLowerCase())).length;
}

/**
 * The one ranking rule used everywhere a "best match" is chosen — within a
 * single merchant's candidates AND across merchants' individual best matches
 * — so that cross-merchant discovery never behaves differently from
 * single-merchant discovery: least discount needed, then most preference
 * matches, then lowest price, then a stable id tiebreak.
 */
function compareMatches(a: MatchedProduct, b: MatchedProduct): number {
  if (a.requiredDiscount !== b.requiredDiscount) return a.requiredDiscount - b.requiredDiscount;
  if (a.preferenceMatches !== b.preferenceMatches) return b.preferenceMatches - a.preferenceMatches;
  if (a.price !== b.price) return a.price - b.price;
  return a.productId.toString().localeCompare(b.productId.toString());
}

/**
 * The deterministic bridge between a validated CustomerIntent and the
 * EXISTING negotiation pipeline's `requestedItems` contract — see
 * docs/decision-contract.md's natural-language intent section. The LLM never
 * chooses a product; this function does, using ONLY persisted catalogue data
 * (category/name/description text, price, inventory) and the merchant's own
 * MerchantPolicy.maxDiscountPercentage — never inventing a discount, price,
 * or feature. A product only qualifies if it could realistically reach
 * `maxBudget` within the merchant's own maximum allowed discount; the actual
 * negotiated price is still decided entirely by the unchanged negotiation/
 * validation pipeline afterward.
 *
 * Matching is a simple case-insensitive substring match against
 * category/name/description — deliberately not Mongo `$text` search, to
 * avoid depending on background text-index build timing.
 */
export async function findBestMatchingProduct(params: FindBestMatchingProductParams): Promise<MatchedProduct | null> {
  const { merchantId, query, maxBudget, quantity, preferences } = params;

  const policy = await MerchantPolicy.findOne({ merchantId, isActive: true });
  if (!policy) {
    throw new Error(`No active MerchantPolicy configured for merchant ${merchantId.toString()}.`);
  }

  const queryRegex = new RegExp(escapeRegExp(query), 'i');
  const candidates = await Product.find({
    merchantId,
    isActive: true,
    $or: [{ category: queryRegex }, { name: queryRegex }, { description: queryRegex }],
  });

  const qualifying: MatchedProduct[] = candidates
    .filter((product) => isSufficientlyStocked(product, quantity))
    .map((product) => ({
      productId: product._id as Types.ObjectId,
      merchantId,
      name: product.name,
      price: product.price,
      requiredDiscount: requiredDiscountPercent(product.price, maxBudget),
      preferenceMatches: preferenceMatchCount(product, preferences),
    }))
    .filter((entry) => entry.requiredDiscount <= policy.maxDiscountPercentage);

  if (qualifying.length === 0) {
    return null;
  }

  qualifying.sort(compareMatches);
  return qualifying[0];
}

/**
 * Product discovery is cross-merchant — see docs/decision-contract.md's
 * cross-merchant discovery section: the shopper's natural-language intent is
 * matched against the catalogue of every merchant that has an active policy,
 * not a single merchant the shopper picked. Merchant selection is therefore
 * this function's OUTPUT (the winning MatchedProduct's `merchantId`), never
 * an input. Implemented as a thin fan-out over the existing, UNCHANGED
 * per-merchant findBestMatchingProduct — every per-merchant qualification
 * rule (stock, policy discount cap, matching) stays identical; only the
 * cross-merchant ranking is new, and it reuses the exact same comparator.
 *
 * Only merchants with an active MerchantPolicy are queried, so a merchant
 * that hasn't configured one yet is silently skipped from discovery rather
 * than aborting the whole search — findBestMatchingProduct's own "no active
 * policy" error is reserved for a caller that explicitly names a merchant
 * lacking one (a genuine misconfiguration in that direct path).
 */
export async function findBestMatchingProductAcrossMerchants(
  params: FindBestMatchingProductAcrossMerchantsParams,
): Promise<MatchedProduct | null> {
  const merchantIdsWithActivePolicy = (await MerchantPolicy.find({ isActive: true }).select('merchantId')).map((policy) =>
    policy.merchantId.toString(),
  );
  if (merchantIdsWithActivePolicy.length === 0) {
    return null;
  }

  const activeMerchants = await Merchant.find({
    _id: { $in: merchantIdsWithActivePolicy },
    isActive: true,
  }).select('_id');

  const candidates: MatchedProduct[] = [];
  for (const merchant of activeMerchants) {
    const match = await findBestMatchingProduct({ merchantId: merchant._id as Types.ObjectId, ...params });
    if (match) {
      candidates.push(match);
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort(compareMatches);
  return candidates[0];
}
