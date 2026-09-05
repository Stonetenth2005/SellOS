import { Types } from 'mongoose';
import { Merchant } from '../models/merchant.model';
import { Offer, OfferDocument } from '../models/offer.model';
import { Order, OrderDocument } from '../models/order.model';
import { LineItemAttrs } from '../models/shared/line-item.schema';
import { OfferAcceptanceError } from './offer-acceptance.errors';
import { recordAuditEvent } from './audit-log.service';

export interface AcceptOfferParams {
  offerId: Types.ObjectId;
  /** Trusted, server-derived (e.g. DEMO_MERCHANT_ID) — never accept this from a client request. */
  merchantId: Types.ObjectId;
  /** Optional, client-supplied — used ONLY to verify against the Offer's own persisted customerId, never to assign one. */
  customerId?: Types.ObjectId;
}

export interface AcceptOfferResult {
  order: OrderDocument;
  alreadyAccepted: boolean;
}

function idKey(id: { toString(): string }): string {
  return id.toString();
}

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}

function toLineItemAttrs(offer: OfferDocument): LineItemAttrs[] {
  return offer.lineItems.map((item) => ({
    productId: item.productId,
    name: item.name,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    unitCost: item.unitCost,
  }));
}

async function findExistingOrder(offerId: Types.ObjectId, merchantId: Types.ObjectId): Promise<OrderDocument | null> {
  return Order.findOne({ offerId, merchantId });
}

/**
 * Turns a validated, persisted Offer into a business Order — see
 * docs/decision-contract.md's Offer→Order section. Creates the Order
 * exclusively from the Offer's own frozen snapshot (lineItems, finalAmount)
 * — never from live Product data, and never recalculates anything the
 * Validator already computed. Duplicates no Candidate Generator/Validator
 * logic; this is pure persistence-layer plumbing between two already-frozen
 * records (Offer, and the Merchant it belongs to, for `currency`).
 *
 * Tenant scoping: every Offer lookup is scoped by `merchantId` — an Offer
 * belonging to a different merchant is indistinguishable from a nonexistent
 * one (OFFER_NOT_FOUND), never revealing its existence. A supplied
 * `customerId` is checked against the Offer's own persisted customerId only
 * — it can reject a mismatch, but can never assign a customer to an Offer
 * that has none (see OFFER_HAS_NO_CUSTOMER below).
 *
 * Concurrency/idempotency: the Offer's status transition (VALIDATED ->
 * ACCEPTED) is done via one atomic `findOneAndUpdate` filtered on
 * `status: 'VALIDATED'` — of any number of simultaneous acceptance calls for
 * the same Offer, MongoDB serializes the writes so only one can ever match.
 * Every other caller's update misses, re-reads the Offer, and either returns
 * the (by-then-existing) Order idempotently or — in the narrow window where
 * the winner hasn't finished creating it yet — throws
 * OFFER_ACCEPT_IN_PROGRESS (409) rather than racing to create a second one.
 * As a last-resort safety net, `Order.offerId`'s existing unique index
 * (docs/data-model.md) means even a duplicate `Order.create` call is
 * rejected at the database level — caught here and converted into the same
 * idempotent response, never a raw Mongo E11000 leaking out.
 *
 * No database transaction wraps the Offer update + Order create: this
 * repo's local MongoDB runs standalone (transactions require a replica
 * set), and the atomic single-document update above already provides the
 * safety property required — a second write, not a torn read.
 */
export async function acceptOffer(params: AcceptOfferParams): Promise<AcceptOfferResult> {
  const { offerId, merchantId, customerId } = params;

  const offer = await Offer.findOne({ _id: offerId, merchantId });
  if (!offer) {
    throw new OfferAcceptanceError('OFFER_NOT_FOUND', `Offer ${idKey(offerId)} was not found.`, 404);
  }

  if (customerId !== undefined && (!offer.customerId || idKey(offer.customerId) !== idKey(customerId))) {
    throw new OfferAcceptanceError(
      'CUSTOMER_MISMATCH',
      `Offer ${idKey(offerId)} does not belong to the supplied customer.`,
      403,
    );
  }

  if (!offer.customerId) {
    throw new OfferAcceptanceError(
      'OFFER_HAS_NO_CUSTOMER',
      `Offer ${idKey(offerId)} has no associated customer and cannot become an Order.`,
      422,
    );
  }

  const merchant = await Merchant.findById(merchantId);
  if (!merchant) {
    // Unreachable in practice — merchantId is server-derived, trusted
    // context that already resolved a real Merchant to create this very
    // Offer. Guarded anyway, since this crosses a trust boundary.
    throw new Error(`Merchant ${idKey(merchantId)} was not found while accepting Offer ${idKey(offerId)}.`);
  }

  const accepted = await Offer.findOneAndUpdate(
    { _id: offerId, merchantId, status: 'VALIDATED' },
    { $set: { status: 'ACCEPTED' } },
    { new: true },
  );

  if (accepted) {
    try {
      const order = await Order.create({
        merchantId: accepted.merchantId,
        customerId: accepted.customerId,
        offerId: accepted._id,
        lineItems: toLineItemAttrs(accepted),
        amount: accepted.finalAmount,
        currency: merchant.currency,
      });
      // Merchant Console "Live Activity" wiring (docs/decision-contract.md
      // §26) — additive only, fires once per genuinely NEW Order (never on
      // the idempotent/already-accepted replay paths below).
      await recordAuditEvent({
        merchantId: accepted.merchantId,
        customerId: accepted.customerId,
        offerId: accepted._id,
        eventType: 'OFFER_ACCEPTED',
        actor: { type: 'CUSTOMER' },
        summary: `Offer accepted at ₹${(accepted.finalAmount / 100).toFixed(2)}.`,
      });
      await recordAuditEvent({
        merchantId: accepted.merchantId,
        customerId: accepted.customerId,
        offerId: accepted._id,
        orderId: order._id,
        eventType: 'ORDER_CREATED',
        actor: { type: 'SYSTEM' },
        summary: `Order created for ₹${(order.amount / 100).toFixed(2)}.`,
      });
      return { order, alreadyAccepted: false };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const existingOrder = await findExistingOrder(accepted._id, merchantId);
        if (existingOrder) {
          return { order: existingOrder, alreadyAccepted: true };
        }
      }
      throw err;
    }
  }

  // The atomic transition didn't happen — either this Offer was never
  // VALIDATED to begin with, or a concurrent call already accepted it.
  // Re-fetch fresh rather than trusting the earlier read.
  const current = await Offer.findOne({ _id: offerId, merchantId });
  if (current?.status === 'ACCEPTED') {
    const existingOrder = await findExistingOrder(offerId, merchantId);
    if (existingOrder) {
      return { order: existingOrder, alreadyAccepted: true };
    }
    throw new OfferAcceptanceError(
      'OFFER_ACCEPT_IN_PROGRESS',
      `Offer ${idKey(offerId)} is being accepted concurrently. Please retry.`,
      409,
    );
  }

  throw new OfferAcceptanceError(
    'OFFER_NOT_ACCEPTABLE',
    `Offer ${idKey(offerId)} has status ${offer.status} and cannot be accepted.`,
    409,
  );
}
