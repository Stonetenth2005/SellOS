import { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';
import { resolveDemoMerchantId } from './decision.controller';
import { issueAuthorization, findActiveAuthorization } from '../services/payment-authorization.service';
import { PaymentAuthorizationDocument } from '../models/payment-authorization.model';
import { ApiErrorResponse, ApiSuccessResponse } from '../types';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const DEFAULT_EXPIRES_IN_MINUTES = 60;
const MAX_CUSTOMER_REF_LENGTH = 200;

function isValidCustomerRef(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_CUSTOMER_REF_LENGTH;
}

// --- Request parsing (allow-list extraction) --------------------------------

export interface ParsedIssueAuthorizationRequestBody {
  /**
   * Diagnostic/demo-only restriction — which merchants this authorization
   * permits paying. Optional: omitted means "every currently active
   * merchant", since merchant selection is a discovery outcome, not
   * something a human authorizer should need to enumerate up front.
   */
  allowedMerchantIds?: Types.ObjectId[];
  maxAmount: number;
  currency: string;
  expiresInMinutes: number;
}

export type ParseIssueAuthorizationRequestBodyResult =
  | { ok: true; value: ParsedIssueAuthorizationRequestBody }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extracts ONLY allowedMerchantIds/maxAmount/currency/expiresInMinutes from
 * the raw request body — an explicit allow-list, mirroring every other
 * controller in this codebase (e.g. decision.controller.ts's
 * parseDecisionRequestBody). `agentId`, `customerRef` (taken from the route
 * param instead), `authorizationId`, `signature`, and anything else the
 * client sends is simply never read — agentId in particular is always the
 * server AGENT_ID constant, never client-suppliable.
 */
export function parseIssueAuthorizationRequestBody(body: unknown): ParseIssueAuthorizationRequestBodyResult {
  if (!isPlainObject(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const { allowedMerchantIds, maxAmount, currency, expiresInMinutes } = body;

  let resolvedAllowedMerchantIds: Types.ObjectId[] | undefined;
  if (allowedMerchantIds !== undefined) {
    if (!Array.isArray(allowedMerchantIds) || allowedMerchantIds.length === 0) {
      return { ok: false, error: 'allowedMerchantIds must be a non-empty array of merchant ids when present.' };
    }
    for (const id of allowedMerchantIds) {
      if (typeof id !== 'string' || !OBJECT_ID_PATTERN.test(id)) {
        return { ok: false, error: 'allowedMerchantIds must contain only valid merchant ids.' };
      }
    }
    resolvedAllowedMerchantIds = (allowedMerchantIds as string[]).map((id) => new Types.ObjectId(id));
  }

  if (!Number.isInteger(maxAmount) || (maxAmount as number) <= 0) {
    return { ok: false, error: 'maxAmount must be a positive integer number of minor currency units.' };
  }
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
    return { ok: false, error: 'currency must be a 3-letter ISO currency code.' };
  }
  let resolvedExpiresInMinutes = DEFAULT_EXPIRES_IN_MINUTES;
  if (expiresInMinutes !== undefined) {
    if (!Number.isInteger(expiresInMinutes) || (expiresInMinutes as number) <= 0) {
      return { ok: false, error: 'expiresInMinutes must be a positive integer when present.' };
    }
    resolvedExpiresInMinutes = expiresInMinutes as number;
  }

  return {
    ok: true,
    value: {
      allowedMerchantIds: resolvedAllowedMerchantIds,
      maxAmount: maxAmount as number,
      currency,
      expiresInMinutes: resolvedExpiresInMinutes,
    },
  };
}

// --- Response shaping --------------------------------------------------------
//
// Deliberately excludes `signature` — the one field that must never leave
// the backend, per the agentic payment security invariants.

function serializeAuthorization(authorization: PaymentAuthorizationDocument) {
  return {
    authorizationId: authorization.authorizationId,
    agentId: authorization.agentId,
    allowedMerchantIds: authorization.allowedMerchantIds.map((id) => id.toString()),
    maxAmount: authorization.maxAmount,
    currency: authorization.currency,
    expiresAt: authorization.expiresAt.toISOString(),
    status: authorization.status,
  };
}

type AuthorizationResponse = Response<ApiSuccessResponse<ReturnType<typeof serializeAuthorization>> | ApiErrorResponse>;

export interface PaymentAuthorizationControllerDeps {
  /** Issuing/system scope stamped on the authorization record — server-derived, never used in any security check. */
  resolveMerchantId?: () => Types.ObjectId;
}

/**
 * The "human authorization" endpoint — request -> validate shape -> resolve
 * server-derived issuing merchant -> issueAuthorization (unchanged business
 * logic) -> map result to HTTP response. Never touches Razorpay in any way.
 * Identity is `customerRef` (the authoritative, cross-merchant shopper
 * identity), not a merchant-scoped Customer document id.
 */
export function createIssueAuthorizationController(
  deps: PaymentAuthorizationControllerDeps = {},
): (req: Request, res: AuthorizationResponse, next: NextFunction) => Promise<void> {
  const resolveMerchantId = deps.resolveMerchantId ?? resolveDemoMerchantId;

  return async function issueAuthorizationHandler(req: Request, res: AuthorizationResponse, next: NextFunction): Promise<void> {
    const customerRef = req.params.customerRef;
    if (!isValidCustomerRef(customerRef)) {
      res.status(400).json({ success: false, message: 'customerRef must be a non-empty string.' });
      return;
    }

    const parsed = parseIssueAuthorizationRequestBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ success: false, message: parsed.error });
      return;
    }

    try {
      const merchantId = resolveMerchantId();
      const expiresAt = new Date(Date.now() + parsed.value.expiresInMinutes * 60_000);

      const authorization = await issueAuthorization({
        merchantId,
        customerRef,
        allowedMerchantIds: parsed.value.allowedMerchantIds,
        maxAmount: parsed.value.maxAmount,
        currency: parsed.value.currency,
        expiresAt,
      });

      res.status(201).json({ success: true, data: serializeAuthorization(authorization) });
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Read-only status endpoint for the demo page — never returns `signature`.
 * Returns the customer's currently-usable (ACTIVE, unexpired) authorization
 * for their customerRef. Deliberately NOT scoped to a merchant: an
 * authorization is meant to work across every merchant named in its own
 * `allowedMerchantIds`, so there is no "issuing merchant" to scope this read
 * by — see payment-authorization.service.ts's findActiveAuthorization.
 */
export function createGetActiveAuthorizationController(): (
  req: Request,
  res: AuthorizationResponse,
  next: NextFunction,
) => Promise<void> {
  return async function getActiveAuthorizationHandler(req: Request, res: AuthorizationResponse, next: NextFunction): Promise<void> {
    const customerRef = req.params.customerRef;
    if (!isValidCustomerRef(customerRef)) {
      res.status(400).json({ success: false, message: 'customerRef must be a non-empty string.' });
      return;
    }

    try {
      const authorization = await findActiveAuthorization({ customerRef });

      if (!authorization) {
        res.status(404).json({ success: false, message: 'No active payment authorization found for this customer.' });
        return;
      }

      res.status(200).json({ success: true, data: serializeAuthorization(authorization) });
    } catch (err) {
      next(err);
    }
  };
}
