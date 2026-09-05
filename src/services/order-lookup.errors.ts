/**
 * Reasons getOrderForMerchant could not return an Order — see
 * order-lookup.service.ts. Currently a single reason: a merchant-scoped
 * miss (nonexistent, or belongs to a different merchant — indistinguishable
 * on purpose, mirroring every other cross-tenant lookup in this contract).
 */
export type OrderLookupErrorReason = 'ORDER_NOT_FOUND';

export class OrderLookupError extends Error {
  readonly reason: OrderLookupErrorReason;
  readonly statusCode = 404;

  constructor(reason: OrderLookupErrorReason, message: string) {
    super(message);
    this.name = 'OrderLookupError';
    this.reason = reason;
  }
}
