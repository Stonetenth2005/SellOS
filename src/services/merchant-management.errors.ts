/**
 * Reasons merchant-management.service.ts operations refuse to proceed — see
 * docs/decision-contract.md §26 for the full HTTP mapping.
 */
export type MerchantManagementErrorReason = 'MERCHANT_NOT_FOUND' | 'POLICY_NOT_FOUND';

export class MerchantManagementError extends Error {
  readonly reason: MerchantManagementErrorReason;
  readonly statusCode: number;

  constructor(reason: MerchantManagementErrorReason, message: string, statusCode: number) {
    super(message);
    this.name = 'MerchantManagementError';
    this.reason = reason;
    this.statusCode = statusCode;
  }
}
