/**
 * Reasons createRazorpayOrderForOrder refused to (or could not) create a
 * Razorpay order for a Business Order — see docs/decision-contract.md's
 * Order→Razorpay section for the full HTTP mapping and why each carries the
 * status code it does.
 */
export type RazorpayOrderCreationErrorReason =
  | 'ORDER_NOT_FOUND'
  | 'ORDER_NOT_PAYABLE'
  | 'PROVIDER_ERROR'
  | 'ORDER_LINK_CONFLICT';

export class RazorpayOrderCreationError extends Error {
  readonly reason: RazorpayOrderCreationErrorReason;
  readonly statusCode: number;

  constructor(reason: RazorpayOrderCreationErrorReason, message: string, statusCode: number) {
    super(message);
    this.name = 'RazorpayOrderCreationError';
    this.reason = reason;
    this.statusCode = statusCode;
  }
}
