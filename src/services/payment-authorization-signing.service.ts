import crypto from 'node:crypto';

/**
 * The exact constraint fields a PaymentAuthorization's signature binds —
 * changing any of these without re-signing invalidates the signature. This is
 * the full extent of this system's "AP2-inspired cryptographic binding": a
 * symmetric HMAC over a canonical JSON representation, verified with
 * crypto.timingSafeEqual — deliberately not SD-JWT/W3C Verifiable
 * Credentials/asymmetric signing, since every party that signs and verifies
 * this is the same SellOS backend (see docs/decision-contract.md's agentic
 * payment section).
 */
export interface AuthorizationSigningFields {
  authorizationId: string;
  /** The authoritative, cross-merchant shopper identity (Customer.customerRef) — see payment-authorization.model.ts. */
  customerRef: string;
  agentId: string;
  allowedMerchantIds: string[];
  maxAmount: number;
  currency: string;
  expiresAt: string;
}

function canonicalize(fields: AuthorizationSigningFields): string {
  return JSON.stringify({
    authorizationId: fields.authorizationId,
    customerRef: fields.customerRef,
    agentId: fields.agentId,
    allowedMerchantIds: [...fields.allowedMerchantIds].sort(),
    maxAmount: fields.maxAmount,
    currency: fields.currency,
    expiresAt: fields.expiresAt,
  });
}

export function signAuthorization(fields: AuthorizationSigningFields, secret: string): string {
  return crypto.createHmac('sha256', secret).update(canonicalize(fields)).digest('hex');
}

/**
 * Constant-time comparison — mirrors razorpay-webhook.middleware.ts's
 * signaturesMatch. Length is checked first (timingSafeEqual throws on
 * mismatched lengths); this leaks no more than the signature length already
 * does, and never throws for a malformed/garbage input.
 */
export function verifyAuthorizationSignature(
  fields: AuthorizationSigningFields,
  signature: string,
  secret: string,
): boolean {
  const expected = signAuthorization(fields, secret);
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const receivedBuffer = Buffer.from(signature, 'utf8');

  if (expectedBuffer.length !== receivedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
}
