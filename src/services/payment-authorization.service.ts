import crypto from 'node:crypto';
import { Types } from 'mongoose';
import { env } from '../config';
import { Customer } from '../models/customer.model';
import { Merchant } from '../models/merchant.model';
import { Offer } from '../models/offer.model';
import { OrderDocument } from '../models/order.model';
import { PaymentAuthorization, PaymentAuthorizationDocument } from '../models/payment-authorization.model';
import { PaymentAuthorizationError } from './payment-authorization.errors';
import { signAuthorization, verifyAuthorizationSignature, AuthorizationSigningFields } from './payment-authorization-signing.service';

/**
 * The one server-side identity every real PaymentAuthorization must carry.
 * Never accepted from a client request — see docs/decision-contract.md's
 * agentic payment section.
 */
export const AGENT_ID = 'sellos-negotiation-agent-v1';

/**
 * Resolves the HMAC secret used to sign/verify PaymentAuthorization
 * documents. Mirrors decision.controller.ts's resolveDemoMerchantId — throws
 * only when something actually tries to sign/verify without it configured;
 * `rawOverride` exists only so tests can exercise the "unset" branch without
 * depending on the real environment.
 */
export function resolveAgentAuthorizationSecret(rawOverride?: string): string {
  const raw = rawOverride ?? env.agentAuthorizationSecret;
  if (!raw) {
    throw new Error('AGENT_AUTHORIZATION_SECRET is not configured.');
  }
  return raw;
}

function toSigningFields(authorization: {
  authorizationId: string;
  customerRef: string;
  agentId: string;
  allowedMerchantIds: Types.ObjectId[];
  maxAmount: number;
  currency: string;
  expiresAt: Date;
}): AuthorizationSigningFields {
  return {
    authorizationId: authorization.authorizationId,
    customerRef: authorization.customerRef,
    agentId: authorization.agentId,
    allowedMerchantIds: authorization.allowedMerchantIds.map((id) => id.toString()),
    maxAmount: authorization.maxAmount,
    currency: authorization.currency,
    expiresAt: authorization.expiresAt.toISOString(),
  };
}

export interface IssueAuthorizationParams {
  /** Issuing/system scope — server-derived, unused in any cross-merchant security check. */
  merchantId: Types.ObjectId;
  /** The authoritative, cross-merchant shopper identity. */
  customerRef: string;
  /**
   * Which merchants this authorization permits paying. Optional — when
   * omitted (or empty), defaults to every currently active Merchant, since
   * merchant selection is a discovery outcome, not something a human should
   * need to enumerate up front.
   */
  allowedMerchantIds?: Types.ObjectId[];
  maxAmount: number;
  currency: string;
  expiresAt: Date;
  /** Test-only override — production callers never pass this, relying on resolveAgentAuthorizationSecret(). */
  secret?: string;
}

/**
 * The "human authorization" step. Records a spending CONSTRAINT — never a
 * payment credential of any kind. `agentId` is always the server AGENT_ID
 * constant; it is never accepted as a parameter here precisely so no caller
 * (controller included) can supply a different one.
 */
export async function issueAuthorization(params: IssueAuthorizationParams): Promise<PaymentAuthorizationDocument> {
  const secret = params.secret ?? resolveAgentAuthorizationSecret();
  const authorizationId = `auth_${crypto.randomUUID()}`;

  const allowedMerchantIds =
    params.allowedMerchantIds && params.allowedMerchantIds.length > 0
      ? params.allowedMerchantIds
      : (await Merchant.find({ isActive: true }).select('_id')).map((m) => m._id as Types.ObjectId);

  const signature = signAuthorization(
    toSigningFields({
      authorizationId,
      customerRef: params.customerRef,
      agentId: AGENT_ID,
      allowedMerchantIds,
      maxAmount: params.maxAmount,
      currency: params.currency,
      expiresAt: params.expiresAt,
    }),
    secret,
  );

  return PaymentAuthorization.create({
    merchantId: params.merchantId,
    customerRef: params.customerRef,
    authorizationId,
    agentId: AGENT_ID,
    allowedMerchantIds,
    maxAmount: params.maxAmount,
    currency: params.currency,
    expiresAt: params.expiresAt,
    status: 'ACTIVE',
    signature,
  });
}

export interface AssertAuthorizationSatisfiesOrderParams {
  authorization: PaymentAuthorizationDocument;
  order: OrderDocument;
  /**
   * The customerRef of the Customer document the Order actually used —
   * resolved by the caller (verifyAuthorizationForOrder), never trusted from
   * a request. This, not a raw Customer._id comparison, is what proves the
   * authorization belongs to the same real-world shopper as the Order: a
   * shopper has one merchant-scoped Customer document PER merchant, so once
   * discovery spans multiple merchants, `order.customerId` and
   * `authorization.customerId` can legitimately be two different documents
   * for the very same person.
   */
  orderCustomerRef: string;
  /** The persisted Offer's own finalAmount — re-derived by the caller, never trusted from the request. */
  offerFinalAmount: number;
  secret: string;
}

/**
 * The deterministic gate — no LLM call anywhere in this function. Checks run
 * in the exact order specified: signature -> status -> expiry -> merchant ->
 * customer -> agent -> Order/Offer amount consistency -> budget. Each
 * client-facing rejection is a typed PaymentAuthorizationError; the
 * Order-vs-Offer amount check is the one exception — a mismatch there is a
 * data-integrity bug (Order.amount is supposed to be frozen from the Offer at
 * acceptance time, see offer-acceptance.service.ts), not a normal rejection
 * reason, so it throws a plain Error instead.
 */
export function assertAuthorizationSatisfiesOrder(params: AssertAuthorizationSatisfiesOrderParams): void {
  const { authorization, order, orderCustomerRef, offerFinalAmount, secret } = params;

  const signatureValid = verifyAuthorizationSignature(toSigningFields(authorization), authorization.signature, secret);
  if (!signatureValid) {
    throw new PaymentAuthorizationError(
      'AUTHORIZATION_TAMPERED',
      `PaymentAuthorization ${authorization.authorizationId} failed signature verification.`,
      409,
    );
  }

  if (authorization.status !== 'ACTIVE') {
    throw new PaymentAuthorizationError(
      'AUTHORIZATION_REVOKED',
      `PaymentAuthorization ${authorization.authorizationId} is not active (status: ${authorization.status}).`,
      409,
    );
  }

  if (authorization.expiresAt.getTime() <= Date.now()) {
    throw new PaymentAuthorizationError(
      'AUTHORIZATION_EXPIRED',
      `PaymentAuthorization ${authorization.authorizationId} expired at ${authorization.expiresAt.toISOString()}.`,
      409,
    );
  }

  const merchantAllowed = authorization.allowedMerchantIds.some((id) => id.equals(order.merchantId));
  if (!merchantAllowed) {
    throw new PaymentAuthorizationError(
      'MERCHANT_NOT_ALLOWED',
      `Merchant ${order.merchantId.toString()} is not in the authorization's allowed merchants.`,
      403,
    );
  }

  if (authorization.customerRef !== orderCustomerRef) {
    throw new PaymentAuthorizationError(
      'CUSTOMER_MISMATCH',
      `PaymentAuthorization ${authorization.authorizationId} does not belong to Order ${order._id.toString()}'s customer.`,
      403,
    );
  }

  if (authorization.agentId !== AGENT_ID) {
    throw new PaymentAuthorizationError(
      'AGENT_NOT_AUTHORIZED',
      `PaymentAuthorization ${authorization.authorizationId} is not authorized for the current agent.`,
      403,
    );
  }

  if (order.amount !== offerFinalAmount) {
    throw new Error(
      `Order ${order._id.toString()} amount (${order.amount}) does not match its Offer's finalAmount (${offerFinalAmount}) — data integrity violation, not a client-facing rejection.`,
    );
  }

  if (order.amount > authorization.maxAmount) {
    throw new PaymentAuthorizationError(
      'AMOUNT_EXCEEDS_BUDGET',
      `Order amount ${order.amount} exceeds the authorization's maxAmount ${authorization.maxAmount}.`,
      409,
    );
  }
}

/**
 * The "GET active authorization" read path — deliberately its own query
 * (status ACTIVE and not yet expired) rather than reusing
 * verifyAuthorizationForOrder's Order-shaped lookup, since this has no Order
 * to bind against; it only answers "is there a currently-usable
 * authorization for this customer".
 */
export async function findActiveAuthorization(params: {
  customerRef: string;
}): Promise<PaymentAuthorizationDocument | null> {
  return PaymentAuthorization.findOne({
    customerRef: params.customerRef,
    status: 'ACTIVE',
    expiresAt: { $gt: new Date() },
  }).sort({ createdAt: -1 });
}

export interface VerifyAuthorizationForOrderParams {
  /** Trusted, server-derived from the Order's own record — see agent-payment.controller.ts. */
  merchantId: Types.ObjectId;
  order: OrderDocument;
  /** Test-only override — production callers never pass this, relying on resolveAgentAuthorizationSecret(). */
  secret?: string;
}

/**
 * Resolves "the customer's active authorization" server-side — the caller
 * never supplies an authorizationId or a customerRef directly. Resolves the
 * Order's own Customer document to its customerRef first (the authoritative,
 * cross-merchant identity — see payment-authorization.model.ts), then looks
 * up the most recently issued authorization for that customerRef, globally
 * (not scoped to `merchantId` — one authorization is meant to work across
 * every merchant its own `allowedMerchantIds` names), regardless of its
 * current status/expiry, so assertAuthorizationSatisfiesOrder can report the
 * precise rejection reason (REVOKED/EXPIRED) rather than a generic NOT_FOUND.
 */
export async function verifyAuthorizationForOrder(
  params: VerifyAuthorizationForOrderParams,
): Promise<PaymentAuthorizationDocument> {
  const secret = params.secret ?? resolveAgentAuthorizationSecret();

  const orderCustomer = await Customer.findById(params.order.customerId);
  if (!orderCustomer) {
    throw new Error(
      `Order ${params.order._id.toString()} references a nonexistent Customer ${params.order.customerId.toString()}.`,
    );
  }

  const authorization = await PaymentAuthorization.findOne({
    customerRef: orderCustomer.customerRef,
  }).sort({ createdAt: -1 });

  if (!authorization) {
    throw new PaymentAuthorizationError(
      'AUTHORIZATION_NOT_FOUND',
      `No payment authorization found for customer ${orderCustomer.customerRef}.`,
      404,
    );
  }

  const offer = await Offer.findById(params.order.offerId);
  if (!offer) {
    throw new Error(
      `Order ${params.order._id.toString()} references a nonexistent Offer ${params.order.offerId.toString()}.`,
    );
  }

  assertAuthorizationSatisfiesOrder({
    authorization,
    order: params.order,
    orderCustomerRef: orderCustomer.customerRef,
    offerFinalAmount: offer.finalAmount,
    secret,
  });

  return authorization;
}
