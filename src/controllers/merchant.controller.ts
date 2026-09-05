import { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';
import {
  registerMerchant,
  updateMerchantPolicy,
  addProduct,
  getMerchantDashboard,
  listMerchantActivity,
  MerchantPolicyInput,
  UpdateMerchantPolicyParams,
} from '../services/merchant-management.service';
import { MerchantManagementError } from '../services/merchant-management.errors';
import { MerchantDocument } from '../models/merchant.model';
import { MerchantPolicyDocument } from '../models/merchant-policy.model';
import { ProductDocument } from '../models/product.model';
import { AuditEventDocument } from '../models/audit-event.model';
import { BUSINESS_OBJECTIVES, BusinessObjective, STRATEGIES, Strategy } from '../models/shared/enums';
import { ApiErrorResponse, ApiSuccessResponse } from '../types';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const MAX_NAME_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 2000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// --- Shared field validators ---------------------------------------------------

function parseAllowedStrategies(value: unknown): Strategy[] | { error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: 'allowedStrategies must be a non-empty array.' };
  }
  for (const entry of value) {
    if (typeof entry !== 'string' || !STRATEGIES.includes(entry as Strategy)) {
      return { error: `allowedStrategies must contain only valid strategies (${STRATEGIES.join(', ')}).` };
    }
  }
  return value as Strategy[];
}

type ParsePolicyFieldsResult = { ok: true; value: Record<string, unknown> } | { ok: false; error: string };

function parsePolicyFields(value: unknown, requireAll: boolean): ParsePolicyFieldsResult {
  if (!isPlainObject(value)) {
    return { ok: false, error: 'policy must be a JSON object.' };
  }
  const result: Record<string, unknown> = {};

  const has = (key: string) => Object.prototype.hasOwnProperty.call(value, key);

  if (requireAll || has('maxDiscountPercentage')) {
    const v = value.maxDiscountPercentage;
    if (typeof v !== 'number' || Number.isNaN(v) || v < 0 || v > 100) {
      return { ok: false, error: 'policy.maxDiscountPercentage must be a number between 0 and 100.' };
    }
    result.maxDiscountPercentage = v;
  }
  if (requireAll || has('minMarginPercentage')) {
    const v = value.minMarginPercentage;
    if (typeof v !== 'number' || Number.isNaN(v) || v < 0 || v > 100) {
      return { ok: false, error: 'policy.minMarginPercentage must be a number between 0 and 100.' };
    }
    result.minMarginPercentage = v;
  }
  if (requireAll || has('maxBundleSize')) {
    const v = value.maxBundleSize;
    if (!Number.isInteger(v) || (v as number) < 0) {
      return { ok: false, error: 'policy.maxBundleSize must be a non-negative integer.' };
    }
    result.maxBundleSize = v;
  }
  if (requireAll || has('maxOfferAmount')) {
    const v = value.maxOfferAmount;
    if (!Number.isInteger(v) || (v as number) <= 0) {
      return { ok: false, error: 'policy.maxOfferAmount must be a positive integer number of minor currency units.' };
    }
    result.maxOfferAmount = v;
  }
  if (requireAll || has('maxTransactionValue')) {
    const v = value.maxTransactionValue;
    if (!Number.isInteger(v) || (v as number) <= 0) {
      return { ok: false, error: 'policy.maxTransactionValue must be a positive integer number of minor currency units.' };
    }
    result.maxTransactionValue = v;
  }
  if (requireAll || has('allowedStrategies')) {
    const parsed = parseAllowedStrategies(value.allowedStrategies);
    if ('error' in parsed) {
      return { ok: false, error: `policy.${parsed.error}` };
    }
    result.allowedStrategies = parsed;
  }
  if (requireAll || has('requiresCustomerApproval')) {
    const v = value.requiresCustomerApproval;
    if (typeof v !== 'boolean') {
      return { ok: false, error: 'policy.requiresCustomerApproval must be a boolean.' };
    }
    result.requiresCustomerApproval = v;
  }

  return { ok: true, value: result };
}

// --- POST /merchants -----------------------------------------------------------

export interface ParsedRegisterMerchantRequestBody {
  name: string;
  description?: string;
  currency: string;
  businessObjective: BusinessObjective;
  policy: MerchantPolicyInput;
}

export type ParseRegisterMerchantRequestBodyResult =
  | { ok: true; value: ParsedRegisterMerchantRequestBody }
  | { ok: false; error: string };

/**
 * Extracts ONLY name/description/currency/businessObjective/policy from the
 * raw request body — the same explicit allow-list pattern every controller
 * in this codebase uses. `merchantCode`/`isActive`/anything else is never
 * read; merchantCode is always server-generated (merchant-management.service.ts).
 */
export function parseRegisterMerchantRequestBody(body: unknown): ParseRegisterMerchantRequestBodyResult {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const { name, description, currency, businessObjective, policy } = body;
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > MAX_NAME_LENGTH) {
    return { ok: false, error: `name must be a non-empty string of at most ${MAX_NAME_LENGTH} characters.` };
  }
  if (description !== undefined && (typeof description !== 'string' || description.length > MAX_DESCRIPTION_LENGTH)) {
    return { ok: false, error: `description must be a string of at most ${MAX_DESCRIPTION_LENGTH} characters when present.` };
  }
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
    return { ok: false, error: 'currency must be a 3-letter ISO currency code.' };
  }
  if (typeof businessObjective !== 'string' || !BUSINESS_OBJECTIVES.includes(businessObjective as BusinessObjective)) {
    return { ok: false, error: `businessObjective must be one of: ${BUSINESS_OBJECTIVES.join(', ')}.` };
  }

  const parsedPolicy = parsePolicyFields(policy, true);
  if (!parsedPolicy.ok) {
    return { ok: false, error: parsedPolicy.error };
  }

  return {
    ok: true,
    value: {
      name: name.trim(),
      description: description as string | undefined,
      currency,
      businessObjective: businessObjective as BusinessObjective,
      policy: parsedPolicy.value as unknown as MerchantPolicyInput,
    },
  };
}

// --- PATCH /merchants/:merchantId/policy ----------------------------------------

export type ParseUpdateMerchantPolicyRequestBodyResult =
  | { ok: true; value: UpdateMerchantPolicyParams }
  | { ok: false; error: string };

export function parseUpdateMerchantPolicyRequestBody(body: unknown): ParseUpdateMerchantPolicyRequestBodyResult {
  const parsed = parsePolicyFields(body, false);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  if (Object.keys(parsed.value).length === 0) {
    return { ok: false, error: 'At least one policy field must be provided.' };
  }
  return { ok: true, value: parsed.value as UpdateMerchantPolicyParams };
}

// --- POST /merchants/:merchantId/products ---------------------------------------

export interface ParsedAddProductRequestBody {
  sku?: string;
  name: string;
  description: string;
  category: string;
  attributes?: Record<string, unknown>;
  price: number;
  cost: number;
  inventory: { quantity: number; trackInventory: boolean; lowStockThreshold?: number };
}

export type ParseAddProductRequestBodyResult =
  | { ok: true; value: ParsedAddProductRequestBody }
  | { ok: false; error: string };

export function parseAddProductRequestBody(body: unknown): ParseAddProductRequestBodyResult {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const { sku, name, description, category, attributes, price, cost, inventory } = body;
  if (sku !== undefined && typeof sku !== 'string') {
    return { ok: false, error: 'sku must be a string when present.' };
  }
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > MAX_NAME_LENGTH) {
    return { ok: false, error: `name must be a non-empty string of at most ${MAX_NAME_LENGTH} characters.` };
  }
  if (typeof description !== 'string' || description.trim().length === 0 || description.length > MAX_DESCRIPTION_LENGTH) {
    return { ok: false, error: `description must be a non-empty string of at most ${MAX_DESCRIPTION_LENGTH} characters.` };
  }
  if (typeof category !== 'string' || category.trim().length === 0) {
    return { ok: false, error: 'category must be a non-empty string.' };
  }
  if (attributes !== undefined && !isPlainObject(attributes)) {
    return { ok: false, error: 'attributes must be a JSON object when present.' };
  }
  if (!Number.isInteger(price) || (price as number) <= 0) {
    return { ok: false, error: 'price must be a positive integer number of minor currency units.' };
  }
  if (!Number.isInteger(cost) || (cost as number) < 0) {
    return { ok: false, error: 'cost must be a non-negative integer number of minor currency units.' };
  }
  if (!isPlainObject(inventory)) {
    return { ok: false, error: 'inventory must be a JSON object.' };
  }
  const { quantity, trackInventory, lowStockThreshold } = inventory;
  if (!Number.isInteger(quantity) || (quantity as number) < 0) {
    return { ok: false, error: 'inventory.quantity must be a non-negative integer.' };
  }
  if (typeof trackInventory !== 'boolean') {
    return { ok: false, error: 'inventory.trackInventory must be a boolean.' };
  }
  if (lowStockThreshold !== undefined && (!Number.isInteger(lowStockThreshold) || (lowStockThreshold as number) < 0)) {
    return { ok: false, error: 'inventory.lowStockThreshold must be a non-negative integer when present.' };
  }

  return {
    ok: true,
    value: {
      sku: sku as string | undefined,
      name: name.trim(),
      description,
      category,
      attributes: attributes as Record<string, unknown> | undefined,
      price: price as number,
      cost: cost as number,
      inventory: { quantity: quantity as number, trackInventory, lowStockThreshold: lowStockThreshold as number | undefined },
    },
  };
}

// --- Response shaping ------------------------------------------------------------

function serializeMerchant(merchant: MerchantDocument) {
  return {
    id: merchant._id.toString(),
    merchantCode: merchant.merchantCode,
    name: merchant.name,
    description: merchant.description,
    currency: merchant.currency,
    businessObjective: merchant.businessObjective,
    isActive: merchant.isActive,
  };
}

function serializePolicy(policy: MerchantPolicyDocument) {
  return {
    id: policy._id.toString(),
    maxDiscountPercentage: policy.maxDiscountPercentage,
    minMarginPercentage: policy.minMarginPercentage,
    maxBundleSize: policy.maxBundleSize,
    maxOfferAmount: policy.maxOfferAmount,
    maxTransactionValue: policy.maxTransactionValue,
    allowedStrategies: policy.allowedStrategies,
    requiresCustomerApproval: policy.requiresCustomerApproval,
  };
}

function serializeProduct(product: ProductDocument) {
  return {
    id: product._id.toString(),
    sku: product.sku,
    name: product.name,
    description: product.description,
    category: product.category,
    price: product.price,
    cost: product.cost,
    inventory: product.inventory,
    isActive: product.isActive,
  };
}

function serializeActivity(event: AuditEventDocument) {
  return {
    id: event._id.toString(),
    eventType: event.eventType,
    actor: event.actor,
    summary: event.summary,
    decision: event.decision,
    reason: event.reason,
    policyResult: event.policyResult,
    metadata: event.metadata,
    createdAt: event.createdAt,
  };
}

type MerchantResponse = Response<ApiSuccessResponse<Record<string, unknown>> | ApiErrorResponse>;

function handleMerchantManagementError(err: unknown, res: MerchantResponse, next: NextFunction): void {
  if (err instanceof MerchantManagementError) {
    res.status(err.statusCode).json({ success: false, message: err.message });
    return;
  }
  next(err);
}

function parseMerchantIdParam(req: Request, res: MerchantResponse): Types.ObjectId | undefined {
  const raw = req.params.merchantId;
  if (typeof raw !== 'string' || !OBJECT_ID_PATTERN.test(raw)) {
    res.status(400).json({ success: false, message: 'merchantId must be a valid id.' });
    return undefined;
  }
  return new Types.ObjectId(raw);
}

// --- Controllers -------------------------------------------------------------

export function createRegisterMerchantController() {
  return async function registerMerchantHandler(req: Request, res: MerchantResponse, next: NextFunction): Promise<void> {
    const parsed = parseRegisterMerchantRequestBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ success: false, message: parsed.error });
      return;
    }
    try {
      const { merchant, policy } = await registerMerchant(parsed.value);
      res.status(201).json({ success: true, data: { merchant: serializeMerchant(merchant), policy: serializePolicy(policy) } });
    } catch (err) {
      handleMerchantManagementError(err, res, next);
    }
  };
}

export function createUpdateMerchantPolicyController() {
  return async function updateMerchantPolicyHandler(req: Request, res: MerchantResponse, next: NextFunction): Promise<void> {
    const merchantId = parseMerchantIdParam(req, res);
    if (!merchantId) return;

    const parsed = parseUpdateMerchantPolicyRequestBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ success: false, message: parsed.error });
      return;
    }
    try {
      const policy = await updateMerchantPolicy(merchantId, parsed.value);
      res.status(200).json({ success: true, data: { policy: serializePolicy(policy) } });
    } catch (err) {
      handleMerchantManagementError(err, res, next);
    }
  };
}

export function createAddProductController() {
  return async function addProductHandler(req: Request, res: MerchantResponse, next: NextFunction): Promise<void> {
    const merchantId = parseMerchantIdParam(req, res);
    if (!merchantId) return;

    const parsed = parseAddProductRequestBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ success: false, message: parsed.error });
      return;
    }
    try {
      const product = await addProduct({ merchantId, ...parsed.value });
      res.status(201).json({ success: true, data: { product: serializeProduct(product) } });
    } catch (err) {
      handleMerchantManagementError(err, res, next);
    }
  };
}

export function createGetMerchantDashboardController() {
  return async function getMerchantDashboardHandler(req: Request, res: MerchantResponse, next: NextFunction): Promise<void> {
    const merchantId = parseMerchantIdParam(req, res);
    if (!merchantId) return;

    try {
      const dashboard = await getMerchantDashboard(merchantId);
      res.status(200).json({
        success: true,
        data: {
          merchant: serializeMerchant(dashboard.merchant),
          policy: dashboard.policy ? serializePolicy(dashboard.policy) : null,
          products: dashboard.products.map(serializeProduct),
        },
      });
    } catch (err) {
      handleMerchantManagementError(err, res, next);
    }
  };
}

export function createGetMerchantActivityController() {
  return async function getMerchantActivityHandler(req: Request, res: MerchantResponse, next: NextFunction): Promise<void> {
    const merchantId = parseMerchantIdParam(req, res);
    if (!merchantId) return;

    try {
      const activity = await listMerchantActivity(merchantId);
      res.status(200).json({ success: true, data: { activity: activity.map(serializeActivity) } });
    } catch (err) {
      handleMerchantManagementError(err, res, next);
    }
  };
}
