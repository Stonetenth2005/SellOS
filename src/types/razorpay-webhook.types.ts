/**
 * Shapes verified against Razorpay's official webhook payload docs
 * (payment.authorized/captured/failed, order.paid) — see docs/data-model.md §2.6/§9.
 * Only the fields SellOS actually reads are declared; Razorpay sends more.
 */
export interface RazorpayPaymentEntity {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  method?: string;
  captured?: boolean;
  error_code?: string | null;
  error_description?: string | null;
  error_source?: string | null;
  error_step?: string | null;
  error_reason?: string | null;
  created_at?: number;
}

export interface RazorpayOrderEntity {
  id: string;
  amount: number;
  currency: string;
  status: string;
  created_at?: number;
}

export interface RazorpayWebhookBody {
  entity?: string;
  account_id?: string;
  event: string;
  contains?: string[];
  payload?: {
    payment?: { entity: RazorpayPaymentEntity };
    order?: { entity: RazorpayOrderEntity };
  };
  // Unix seconds — when Razorpay fired this webhook. Used as the capture
  // timestamp fallback since the payment entity carries no captured_at field.
  created_at?: number;
}

export const SUPPORTED_RAZORPAY_WEBHOOK_EVENTS = [
  'payment.authorized',
  'payment.captured',
  'payment.failed',
  'order.paid',
] as const;

export type SupportedRazorpayWebhookEvent = (typeof SUPPORTED_RAZORPAY_WEBHOOK_EVENTS)[number];
