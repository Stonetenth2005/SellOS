export const BUSINESS_OBJECTIVES = ['MAXIMIZE_REVENUE', 'MAXIMIZE_MARGIN', 'CLEAR_INVENTORY', 'BALANCED'] as const;
export type BusinessObjective = (typeof BUSINESS_OBJECTIVES)[number];

export const STRATEGIES = ['DIRECT', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT', 'NONE'] as const;
export type Strategy = (typeof STRATEGIES)[number];

export const OFFER_STATUSES = ['DRAFT', 'VALIDATED', 'PRESENTED', 'ACCEPTED', 'REJECTED', 'EXPIRED'] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const ORDER_STATUSES = ['CREATED', 'CONFIRMED', 'FULFILLED', 'CANCELLED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = ['PENDING', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'REFUNDED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_METHODS = ['CARD', 'NETBANKING', 'WALLET', 'UPI', 'EMI'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_AUTHORIZATION_STATUSES = ['ACTIVE', 'REVOKED'] as const;
export type PaymentAuthorizationStatus = (typeof PAYMENT_AUTHORIZATION_STATUSES)[number];

export const AUDIT_EVENT_TYPES = [
  'INTENT_RECEIVED',
  'CATALOG_SEARCHED',
  'PRODUCT_SELECTED',
  'OFFER_CREATED',
  'POLICY_CHECKED',
  'OFFER_PRESENTED',
  'OFFER_ACCEPTED',
  'ORDER_CREATED',
  'PAYMENT_INITIATED',
  'PAYMENT_SUCCEEDED',
  'PAYMENT_FAILED',
  'RECOVERY_ACTION',
] as const;
export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

export const ACTOR_TYPES = ['MERCHANT_AGENT', 'CUSTOMER', 'SYSTEM', 'MERCHANT_USER'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];
