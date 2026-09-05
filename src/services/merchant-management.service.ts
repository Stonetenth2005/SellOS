import crypto from 'node:crypto';
import { Types } from 'mongoose';
import { Merchant, MerchantDocument } from '../models/merchant.model';
import { MerchantPolicy, MerchantPolicyDocument } from '../models/merchant-policy.model';
import { Product, ProductDocument } from '../models/product.model';
import { AuditEvent, AuditEventDocument } from '../models/audit-event.model';
import { BusinessObjective, Strategy } from '../models/shared/enums';
import { MerchantManagementError } from './merchant-management.errors';

// --- Registration -------------------------------------------------------------

export interface MerchantPolicyInput {
  maxDiscountPercentage: number;
  minMarginPercentage: number;
  maxBundleSize: number;
  maxOfferAmount: number;
  maxTransactionValue: number;
  allowedStrategies: Strategy[];
  requiresCustomerApproval: boolean;
}

export interface RegisterMerchantParams {
  name: string;
  description?: string;
  currency: string;
  businessObjective: BusinessObjective;
  policy: MerchantPolicyInput;
}

export interface RegisterMerchantResult {
  merchant: MerchantDocument;
  policy: MerchantPolicyDocument;
}

function generateMerchantCode(name: string): string {
  const slug = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return `${slug || 'MERCHANT'}-${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * Registers a new Merchant + its one active MerchantPolicy together — a
 * merchant is not genuinely discoverable (findBestMatchingProductAcrossMerchants,
 * §25) until both exist, so this is the one entry point a Merchant Console
 * "sign up" action needs. Neither model changed — this is new orchestration
 * over the existing, unmodified schemas (§26).
 */
export async function registerMerchant(params: RegisterMerchantParams): Promise<RegisterMerchantResult> {
  const merchant = await Merchant.create({
    merchantCode: generateMerchantCode(params.name),
    name: params.name,
    description: params.description,
    currency: params.currency,
    businessObjective: params.businessObjective,
    isActive: true,
  });

  const policy = await MerchantPolicy.create({
    merchantId: merchant._id,
    ...params.policy,
    isActive: true,
  });

  return { merchant, policy };
}

// --- Policy update (editable dashboard) --------------------------------------

export type UpdateMerchantPolicyParams = Partial<MerchantPolicyInput>;

/**
 * Updates the merchant's one active policy IN PLACE — merchant-policy.model.ts's
 * own partial-unique index ({merchantId, isActive:true}) permits exactly one
 * active policy per merchant, so "editable policy" means updating that single
 * document's fields, not creating a new one alongside it.
 */
export async function updateMerchantPolicy(
  merchantId: Types.ObjectId,
  updates: UpdateMerchantPolicyParams,
): Promise<MerchantPolicyDocument> {
  const policy = await MerchantPolicy.findOneAndUpdate(
    { merchantId, isActive: true },
    { $set: updates },
    { new: true, runValidators: true },
  );
  if (!policy) {
    throw new MerchantManagementError('POLICY_NOT_FOUND', `No active policy found for merchant ${merchantId.toString()}.`, 404);
  }
  return policy;
}

// --- Product catalogue --------------------------------------------------------

export interface AddProductParams {
  merchantId: Types.ObjectId;
  sku?: string;
  name: string;
  description: string;
  category: string;
  attributes?: Record<string, unknown>;
  price: number;
  cost: number;
  inventory: { quantity: number; trackInventory: boolean; lowStockThreshold?: number };
}

export async function addProduct(params: AddProductParams): Promise<ProductDocument> {
  const merchant = await Merchant.findById(params.merchantId);
  if (!merchant) {
    throw new MerchantManagementError('MERCHANT_NOT_FOUND', `Merchant ${params.merchantId.toString()} was not found.`, 404);
  }

  return Product.create({
    merchantId: params.merchantId,
    sku: params.sku,
    name: params.name,
    description: params.description,
    category: params.category,
    attributes: params.attributes ?? {},
    price: params.price,
    cost: params.cost,
    inventory: params.inventory,
    isActive: true,
    complementaryProducts: [],
    substituteProducts: [],
  });
}

// --- Dashboard read ------------------------------------------------------------

export interface MerchantDashboard {
  merchant: MerchantDocument;
  policy: MerchantPolicyDocument | null;
  products: ProductDocument[];
}

export async function getMerchantDashboard(merchantId: Types.ObjectId): Promise<MerchantDashboard> {
  const merchant = await Merchant.findById(merchantId);
  if (!merchant) {
    throw new MerchantManagementError('MERCHANT_NOT_FOUND', `Merchant ${merchantId.toString()} was not found.`, 404);
  }

  const [policy, products] = await Promise.all([
    MerchantPolicy.findOne({ merchantId, isActive: true }),
    Product.find({ merchantId }).sort({ createdAt: -1 }),
  ]);

  return { merchant, policy, products };
}

// --- Live activity -------------------------------------------------------------

export async function listMerchantActivity(merchantId: Types.ObjectId, limit = 50): Promise<AuditEventDocument[]> {
  const merchant = await Merchant.findById(merchantId);
  if (!merchant) {
    throw new MerchantManagementError('MERCHANT_NOT_FOUND', `Merchant ${merchantId.toString()} was not found.`, 404);
  }

  return AuditEvent.find({ merchantId }).sort({ createdAt: -1 }).limit(limit);
}
