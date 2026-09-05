/**
 * Reasons verifyAuthorizationForOrder refused to authorize an agent-initiated
 * payment — see docs/decision-contract.md's agentic payment section for the
 * full HTTP mapping and why each carries the status code it does.
 */
export type PaymentAuthorizationErrorReason =
  | 'AUTHORIZATION_NOT_FOUND'
  | 'AUTHORIZATION_TAMPERED'
  | 'AUTHORIZATION_REVOKED'
  | 'AUTHORIZATION_EXPIRED'
  | 'MERCHANT_NOT_ALLOWED'
  | 'CUSTOMER_MISMATCH'
  | 'AGENT_NOT_AUTHORIZED'
  | 'AMOUNT_EXCEEDS_BUDGET';

export class PaymentAuthorizationError extends Error {
  readonly reason: PaymentAuthorizationErrorReason;
  readonly statusCode: number;

  constructor(reason: PaymentAuthorizationErrorReason, message: string, statusCode: number) {
    super(message);
    this.name = 'PaymentAuthorizationError';
    this.reason = reason;
    this.statusCode = statusCode;
  }
}
