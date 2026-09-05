import { Types } from 'mongoose';
import { Order, OrderDocument } from '../models/order.model';
import { RazorpayOrderProvider } from './razorpay-order-provider.service';
import { RazorpayOrderCreationError } from './razorpay-order.errors';

export interface CreateRazorpayOrderParams {
  orderId: Types.ObjectId;
  /** Trusted, server-derived (e.g. DEMO_MERCHANT_ID) — never accept this from a client request. */
  merchantId: Types.ObjectId;
}

export interface CreateRazorpayOrderResult {
  order: OrderDocument;
  razorpayOrderId: string;
  amount: number;
  currency: string;
  alreadyCreated: boolean;
}

function idKey(id: { toString(): string }): string {
  return id.toString();
}

/**
 * Creates a Razorpay order for an existing, payable Business Order — see
 * docs/decision-contract.md's Order→Razorpay section. The amount/currency
 * sent to Razorpay come exclusively from the persisted Order (itself frozen
 * from a validated Offer, §12/§17) — never recalculated from Product/Offer
 * data, never trusted from an HTTP request. Persists only the resulting
 * `razorpay.orderId` onto the existing Order schema field — no secret or
 * credential of any kind is ever stored on the Order.
 *
 * Tenant scoping: the Order lookup is scoped by `merchantId` — a foreign
 * merchant's Order is indistinguishable from a nonexistent one
 * (ORDER_NOT_FOUND), mirroring offer-acceptance.service.ts's tenant
 * isolation.
 *
 * Idempotency: if the Order already has a `razorpay.orderId`, this never
 * calls the provider again — it simply returns the existing linkage. This
 * satisfies "never create a second Razorpay Order for an already-associated
 * Business Order" definitionally, and also means a provider failure can
 * never corrupt the Order: the DB write only ever happens after a
 * successful provider call, and only once per Order.
 *
 * Only an Order with `orderStatus: 'CREATED'` may start a payment — a
 * CONFIRMED/FULFILLED Order is already paid (nothing to do), a CANCELLED
 * Order should never accept a payment.
 *
 * A narrow concurrent-creation race is possible (two calls both observe no
 * `razorpay.orderId` yet and both call the provider) since Razorpay's API
 * has no server-side conditional-write primitive to guard against it; the
 * atomic `findOneAndUpdate` below still guarantees only one call's result
 * ever gets persisted — the other's real (but now-orphaned) Razorpay order
 * is simply never linked or returned. Flagged, not silently ignored — see
 * docs/decision-contract.md.
 */
export async function createRazorpayOrderForOrder(
  params: CreateRazorpayOrderParams,
  provider: RazorpayOrderProvider,
): Promise<CreateRazorpayOrderResult> {
  const { orderId, merchantId } = params;

  const order = await Order.findOne({ _id: orderId, merchantId });
  if (!order) {
    throw new RazorpayOrderCreationError('ORDER_NOT_FOUND', `Order ${idKey(orderId)} was not found.`, 404);
  }

  if (order.razorpay?.orderId) {
    return {
      order,
      razorpayOrderId: order.razorpay.orderId,
      amount: order.amount,
      currency: order.currency,
      alreadyCreated: true,
    };
  }

  if (order.orderStatus !== 'CREATED') {
    throw new RazorpayOrderCreationError(
      'ORDER_NOT_PAYABLE',
      `Order ${idKey(orderId)} has status ${order.orderStatus} and cannot start a payment.`,
      409,
    );
  }

  let created;
  try {
    created = await provider.createOrder({
      amount: order.amount,
      currency: order.currency,
      receipt: idKey(order._id),
    });
  } catch {
    // Never leak the underlying provider error (could carry SDK/network
    // internals) — a fixed, generic message only, mirroring
    // commercial-agent.service.ts's PROVIDER_ERROR handling.
    throw new RazorpayOrderCreationError(
      'PROVIDER_ERROR',
      'The payment provider is temporarily unavailable. Please try again.',
      503,
    );
  }

  const updated = await Order.findOneAndUpdate(
    { _id: orderId, merchantId, orderStatus: 'CREATED', 'razorpay.orderId': { $exists: false } },
    { $set: { 'razorpay.orderId': created.id } },
    { new: true },
  );

  if (updated) {
    return {
      order: updated,
      razorpayOrderId: created.id,
      amount: order.amount,
      currency: order.currency,
      alreadyCreated: false,
    };
  }

  // Lost the race — another call already linked a Razorpay order first.
  // This call's own (real) Razorpay order is simply unused; the persisted
  // mapping is the one source of truth we return.
  const current = await Order.findOne({ _id: orderId, merchantId });
  if (current?.razorpay?.orderId) {
    return {
      order: current,
      razorpayOrderId: current.razorpay.orderId,
      amount: current.amount,
      currency: current.currency,
      alreadyCreated: true,
    };
  }

  throw new RazorpayOrderCreationError(
    'ORDER_LINK_CONFLICT',
    `Order ${idKey(orderId)} could not be linked to a Razorpay order — please retry.`,
    409,
  );
}
