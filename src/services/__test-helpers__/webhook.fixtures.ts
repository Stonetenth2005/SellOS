import { Types } from 'mongoose';
import { Customer } from '../../models/customer.model';
import { Merchant } from '../../models/merchant.model';
import { Offer } from '../../models/offer.model';
import { Order, OrderDocument } from '../../models/order.model';
import { OrderStatus } from '../../models/shared/enums';

let sequence = 0;
function unique(prefix: string): string {
  sequence += 1;
  return `${prefix}_${process.pid}_${Date.now()}_${sequence}`;
}

export interface CreateOrderFixtureOptions {
  orderStatus?: OrderStatus;
  razorpayOrderId?: string;
  amount?: number;
}

/**
 * Builds a full Merchant/Customer/Offer/Order chain so webhook-processing
 * tests can exercise the real Order/Payment models against a real database,
 * with a Razorpay order id already linked (as it would be by the — out of
 * scope here — order-creation flow that runs before any payment webhook).
 */
export async function createOrderFixture(options: CreateOrderFixtureOptions = {}): Promise<OrderDocument> {
  const amount = options.amount ?? 50000;

  const merchant = await Merchant.create({
    merchantCode: unique('merchant'),
    name: 'Test Merchant',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: true,
  });

  const customer = await Customer.create({
    merchantId: merchant._id,
    customerRef: unique('customer'),
  });

  const lineItems = [
    { productId: new Types.ObjectId(), name: 'Widget', quantity: 1, unitPrice: amount, unitCost: Math.floor(amount / 2) },
  ];

  const offer = await Offer.create({
    merchantId: merchant._id,
    policyId: new Types.ObjectId(),
    strategy: 'DIRECT',
    lineItems,
    originalAmount: amount,
    discountAmount: 0,
    finalAmount: amount,
    expectedMarginAmount: amount - Math.floor(amount / 2),
    expectedMarginPercent: 50,
    explanation: 'Direct sale',
    status: 'ACCEPTED',
  });

  return Order.create({
    merchantId: merchant._id,
    customerId: customer._id,
    offerId: offer._id,
    lineItems,
    amount,
    currency: 'INR',
    orderStatus: options.orderStatus ?? 'CREATED',
    razorpay: { orderId: options.razorpayOrderId ?? unique('order') },
  });
}
