import { Types } from 'mongoose';
import { Merchant } from '../models/merchant.model';
import { MerchantPolicy } from '../models/merchant-policy.model';
import { Product, ProductDocument } from '../models/product.model';
import { Customer } from '../models/customer.model';
import { Order } from '../models/order.model';
import { DecisionInput, DecisionProduct } from '../types/decision-contract.types';
import { DecisionInputAssemblyError } from './decision-input-builder.errors';

// Per docs/decision-contract.md §3.3/§9 note 4: a live, bounded query — not
// a new stored field. Kept small since this is reasoning context only, not
// a paginated listing.
const RECENT_ORDER_LIMIT = 5;

export interface BuildDecisionInputParams {
  /** Trusted, server-derived — never accept this from a client request. */
  merchantId: Types.ObjectId;
  requestedItems: Array<{ productId: Types.ObjectId; quantity: number }>;
  /** Optional — must already be known to belong to merchantId by the caller's own lookup, or this throws CUSTOMER_NOT_FOUND. */
  customerId?: Types.ObjectId;
}

function idKey(id: { toString(): string }): string {
  return id.toString();
}

function toDecisionProduct(product: ProductDocument): DecisionProduct {
  return {
    productId: product._id,
    name: product.name,
    category: product.category,
    attributes: product.attributes,
    price: product.price,
    cost: product.cost,
    isActive: product.isActive,
    inventory: {
      quantity: product.inventory.quantity,
      trackInventory: product.inventory.trackInventory,
      lowStockThreshold: product.inventory.lowStockThreshold,
    },
    complementaryProducts: product.complementaryProducts,
    substituteProducts: product.substituteProducts,
  };
}

/**
 * Assembles a DecisionInput (docs/decision-contract.md §3) entirely from
 * persisted backend state, scoped to `merchantId` at every single query —
 * this is the one place a cross-tenant reference (a product or customer
 * belonging to a different merchant) gets caught and rejected, before the
 * Candidate Generator or Validator ever run. Duplicates none of their logic:
 * this only resolves and shapes data, exactly per the existing §3/§10/§11
 * contract — no candidate discovery, no economics, no policy checks.
 *
 * Throws DecisionInputAssemblyError (400-appropriate, safe to expose to the
 * client — see decision-input-builder.errors.ts) for a client-caused
 * problem: an empty request, an unresolvable/foreign product reference, or
 * an unresolvable/foreign customer reference.
 *
 * Throws a plain Error (never client-facing — the caller should route this
 * to a generic 500) for a merchant/policy misconfiguration: `merchantId`
 * itself doesn't resolve to an active Merchant, or that merchant has no
 * active MerchantPolicy. Neither can legitimately be the client's fault once
 * `merchantId` is server-derived (see docs/decision-contract.md §16), so
 * neither gets a specific, exposed message.
 */
export async function buildDecisionInput(params: BuildDecisionInputParams): Promise<DecisionInput> {
  const { merchantId, requestedItems, customerId } = params;

  if (requestedItems.length === 0) {
    throw new DecisionInputAssemblyError('EMPTY_REQUESTED_ITEMS', 'requestedItems must contain at least one item.');
  }

  const merchant = await Merchant.findOne({ _id: merchantId, isActive: true });
  if (!merchant) {
    throw new Error(`Configured merchant ${idKey(merchantId)} was not found or is not active.`);
  }

  const policy = await MerchantPolicy.findOne({ merchantId, isActive: true });
  if (!policy) {
    throw new Error(`No active MerchantPolicy configured for merchant ${idKey(merchantId)}.`);
  }

  // First pass: fetch exactly the requested products, scoped to this
  // merchant — fail fast on a missing/foreign reference.
  const requestedIds = requestedItems.map((item) => item.productId);
  const requestedProducts = await Product.find({ _id: { $in: requestedIds }, merchantId });
  const requestedById = new Map(requestedProducts.map((p) => [idKey(p._id), p]));
  for (const item of requestedItems) {
    if (!requestedById.has(idKey(item.productId))) {
      throw new DecisionInputAssemblyError(
        'INVALID_PRODUCT_REFERENCE',
        `Product ${idKey(item.productId)} does not exist for this merchant.`,
      );
    }
  }

  // Second pass: resolve every complementary/substitute product the
  // Candidate Generator might need. An absent or cross-merchant id is simply
  // excluded — mirroring how generateCommercialCandidates already treats an
  // unresolvable related product (docs/decision-contract.md §11), not an
  // error, since these are merchant-declared catalog hints, not client input.
  const relatedIds = new Set<string>();
  for (const product of requestedProducts) {
    for (const id of [...product.complementaryProducts, ...product.substituteProducts]) {
      relatedIds.add(idKey(id));
    }
  }
  for (const id of requestedIds) {
    relatedIds.delete(idKey(id));
  }

  const relatedProducts = relatedIds.size
    ? await Product.find({ _id: { $in: [...relatedIds].map((id) => new Types.ObjectId(id)) }, merchantId })
    : [];

  const products: DecisionProduct[] = [...requestedProducts, ...relatedProducts].map(toDecisionProduct);

  let customer: DecisionInput['customer'];
  if (customerId) {
    const customerDoc = await Customer.findOne({ _id: customerId, merchantId });
    if (!customerDoc) {
      throw new DecisionInputAssemblyError(
        'CUSTOMER_NOT_FOUND',
        `Customer ${idKey(customerId)} does not exist for this merchant.`,
      );
    }

    const recentOrders = await Order.find({ customerId, merchantId })
      .sort({ createdAt: -1 })
      .limit(RECENT_ORDER_LIMIT)
      .select('lineItems.productId');
    const recentPurchaseHistory = [
      ...new Set(recentOrders.flatMap((order) => order.lineItems.map((li) => idKey(li.productId)))),
    ].map((id) => new Types.ObjectId(id));

    customer = {
      customerId: customerDoc._id,
      displayName: customerDoc.displayName,
      stats: customerDoc.stats,
      isRepeatCustomer: (customerDoc.stats?.totalOrders ?? 0) > 0,
      recentPurchaseHistory,
    };
  }

  return {
    merchantId,
    merchant: { businessObjective: merchant.businessObjective, currency: merchant.currency },
    policy: {
      policyId: policy._id,
      maxDiscountPercentage: policy.maxDiscountPercentage,
      minMarginPercentage: policy.minMarginPercentage,
      maxBundleSize: policy.maxBundleSize,
      maxOfferAmount: policy.maxOfferAmount,
      maxTransactionValue: policy.maxTransactionValue,
      allowedStrategies: policy.allowedStrategies,
      requiresCustomerApproval: policy.requiresCustomerApproval,
    },
    customer,
    requestedItems,
    products,
  };
}
