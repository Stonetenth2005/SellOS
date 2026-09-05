/**
 * Reasons acceptOffer refused to turn an Offer into an Order — see
 * docs/decision-contract.md's Offer→Order section for the full HTTP mapping
 * and why each carries the status code it does.
 */
export type OfferAcceptanceErrorReason =
  | 'OFFER_NOT_FOUND'
  | 'CUSTOMER_MISMATCH'
  | 'OFFER_HAS_NO_CUSTOMER'
  | 'OFFER_NOT_ACCEPTABLE'
  | 'OFFER_ACCEPT_IN_PROGRESS';

export class OfferAcceptanceError extends Error {
  readonly reason: OfferAcceptanceErrorReason;
  readonly statusCode: number;

  constructor(reason: OfferAcceptanceErrorReason, message: string, statusCode: number) {
    super(message);
    this.name = 'OfferAcceptanceError';
    this.reason = reason;
    this.statusCode = statusCode;
  }
}
