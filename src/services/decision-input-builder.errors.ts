/**
 * Reasons a DecisionInput could not be assembled from CLIENT-supplied data —
 * always the caller's own fault (a bad/foreign product or customer
 * reference, or an empty request), always safe to explain back to the
 * client. Deliberately distinct from a merchant/policy misconfiguration
 * (thrown as a plain Error by decision-input-builder.service.ts) — that is
 * never the client's fault and must never get a specific, exposed message
 * (see docs/decision-contract.md §16).
 */
export type DecisionInputAssemblyErrorReason = 'EMPTY_REQUESTED_ITEMS' | 'INVALID_PRODUCT_REFERENCE' | 'CUSTOMER_NOT_FOUND';

export class DecisionInputAssemblyError extends Error {
  readonly reason: DecisionInputAssemblyErrorReason;
  readonly statusCode = 400;

  constructor(reason: DecisionInputAssemblyErrorReason, message: string) {
    super(message);
    this.name = 'DecisionInputAssemblyError';
    this.reason = reason;
  }
}
