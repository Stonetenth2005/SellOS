import { OrderDocument } from '../models/order.model';
import { PaymentAuthorizationDocument } from '../models/payment-authorization.model';

/**
 * Result of initiating a payment through a rail — always derived from the
 * persisted Order, never from client input. `keyId` is Razorpay's PUBLIC key
 * (safe to expose to a checkout frontend); no rail ever returns a secret.
 */
export interface PaymentRailResult {
  razorpayOrderId: string;
  amount: number;
  currency: string;
  keyId?: string;
}

/**
 * The seam between the deterministic authorization gate and actual payment
 * execution. `RazorpayCheckoutPaymentRail` is the only implementation today;
 * a future rail (e.g. a Razorpay UPI Reserve Pay adapter, once that capability
 * is confirmed available to this account) implements the same interface and
 * is swapped in at its one construction site — nothing in negotiation, Offer,
 * Order, or the webhook changes. See docs/decision-contract.md.
 */
export interface PaymentRail {
  createPayment(order: OrderDocument, authorization: PaymentAuthorizationDocument): Promise<PaymentRailResult>;
}
