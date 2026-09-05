import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import type { runNaturalLanguageNegotiation as RunNlFn } from './natural-language-negotiation.service';
import type { acceptOffer as AcceptOfferFn } from './offer-acceptance.service';
import type { initiateAgentPayment as InitiateAgentPaymentFn } from './agent-payment.service';
import type { issueAuthorization as IssueAuthorizationFn } from './payment-authorization.service';
import type { processRazorpayWebhookEvent as ProcessWebhookFn } from './razorpay-webhook.service';
import type { RazorpayOrderProvider } from './razorpay-order-provider.service';
import type { RazorpayCheckoutPaymentRail as RazorpayCheckoutPaymentRailClass } from './razorpay-checkout-payment-rail.service';
import type { LlmCompletionRequest, LlmCompletionResult, LlmProvider } from '../types/llm-provider.types';
import type { Merchant as MerchantModel } from '../models/merchant.model';
import type { MerchantPolicy as MerchantPolicyModel } from '../models/merchant-policy.model';
import type { Customer as CustomerModel } from '../models/customer.model';
import type { Product as ProductModel } from '../models/product.model';
import type { Order as OrderModel } from '../models/order.model';

/**
 * The golden demo scenario (STEP 12), run for real end-to-end, no
 * hardcoding: "I want good wireless headphones under ₹4,800 with long
 * battery life" -> LLM intent extraction (fake provider) -> deterministic
 * validation -> deterministic catalogue resolution -> real negotiation ->
 * Offer -> Order (existing acceptOffer, unmodified) -> agent-pay (existing
 * agentic payment authorization layer, unmodified) -> existing webhook ->
 * CONFIRMED. Every "existing"/"unmodified" piece here is proven, not
 * assumed, by importing and calling the real functions.
 */

let runNaturalLanguageNegotiation: typeof RunNlFn;
let acceptOffer: typeof AcceptOfferFn;
let initiateAgentPayment: typeof InitiateAgentPaymentFn;
let issueAuthorization: typeof IssueAuthorizationFn;
let processRazorpayWebhookEvent: typeof ProcessWebhookFn;
let RazorpayCheckoutPaymentRail: typeof RazorpayCheckoutPaymentRailClass;
let Merchant: typeof MerchantModel;
let MerchantPolicy: typeof MerchantPolicyModel;
let Customer: typeof CustomerModel;
let Product: typeof ProductModel;
let Order: typeof OrderModel;

const SECRET = 'test_agent_authorization_secret_for_nl_flow_integration';

before(async () => {
  process.env.AGENT_AUTHORIZATION_SECRET = SECRET;
  const { connectTestDatabase } = await import('./__test-helpers__/db.js');
  await connectTestDatabase('natural-language-negotiation-flow-integration');

  ({ runNaturalLanguageNegotiation } = await import('./natural-language-negotiation.service.js'));
  ({ acceptOffer } = await import('./offer-acceptance.service.js'));
  ({ initiateAgentPayment } = await import('./agent-payment.service.js'));
  ({ issueAuthorization } = await import('./payment-authorization.service.js'));
  ({ processRazorpayWebhookEvent } = await import('./razorpay-webhook.service.js'));
  ({ RazorpayCheckoutPaymentRail } = await import('./razorpay-checkout-payment-rail.service.js'));
  ({ Merchant } = await import('../models/merchant.model.js'));
  ({ MerchantPolicy } = await import('../models/merchant-policy.model.js'));
  ({ Customer } = await import('../models/customer.model.js'));
  ({ Product } = await import('../models/product.model.js'));
  ({ Order } = await import('../models/order.model.js'));
});

after(async () => {
  const { disconnectTestDatabase } = await import('./__test-helpers__/db.js');
  await disconnectTestDatabase();
});

class ScriptedProvider implements LlmProvider {
  private callIndex = 0;
  constructor(private readonly responses: string[]) {}
  async complete(_request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    const raw = this.responses[this.callIndex];
    this.callIndex += 1;
    if (raw === undefined) throw new Error('ScriptedProvider ran out of scripted responses');
    return { raw };
  }
}

let fakeOrderSequence = 0;
class FakeRazorpayOrderProvider implements RazorpayOrderProvider {
  constructor(private readonly razorpayOrderId = `order_NL_${++fakeOrderSequence}`) {}
  async createOrder(request: { amount: number; currency: string }) {
    return { id: this.razorpayOrderId, amount: request.amount, currency: request.currency, status: 'created' };
  }
}

function paymentCapturedBody(razorpayOrderId: string, paymentId: string, amount: number): string {
  return JSON.stringify({
    entity: 'event',
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: paymentId, entity: 'payment', amount, currency: 'INR', status: 'captured', order_id: razorpayOrderId,
          method: 'card', captured: true, error_code: null, error_description: null, created_at: 1700000000,
        },
      },
    },
    created_at: 1700000006,
  });
}

function orderPaidBody(razorpayOrderId: string, paymentId: string, amount: number): string {
  return JSON.stringify({
    entity: 'event',
    event: 'order.paid',
    payload: {
      order: { entity: { id: razorpayOrderId, amount, currency: 'INR', status: 'paid', created_at: 1700000000 } },
      payment: {
        entity: {
          id: paymentId, entity: 'payment', amount, currency: 'INR', status: 'captured', order_id: razorpayOrderId,
          method: 'card', captured: true, error_code: null, error_description: null, created_at: 1700000000,
        },
      },
    },
    created_at: 1700000007,
  });
}

test('golden scenario: "I want good wireless headphones under ₹4,800 with long battery life" -> CONFIRMED', async () => {
  const merchant = await Merchant.create({
    merchantCode: `merchant-${new Types.ObjectId().toString()}`,
    name: 'Acme Electronics',
    currency: 'INR',
    businessObjective: 'BALANCED',
    isActive: true,
  });
  await MerchantPolicy.create({
    merchantId: merchant._id,
    maxDiscountPercentage: 5,
    minMarginPercentage: 20,
    maxBundleSize: 3,
    maxOfferAmount: 5000000,
    maxTransactionValue: 10000000,
    allowedStrategies: ['DIRECT', 'CROSS_SELL', 'BUNDLE', 'SUBSTITUTE', 'DISCOUNT'],
    requiresCustomerApproval: true,
    isActive: true,
  });
  const customer = await Customer.create({ merchantId: merchant._id, customerRef: `cust-${new Types.ObjectId().toString()}` });
  const headphones = await Product.create({
    merchantId: merchant._id,
    name: 'Premium Wireless Headphones',
    description: 'Over-ear wireless headphones with long battery life and active noise cancellation.',
    category: 'Audio',
    attributes: { batteryLifeHours: 40 },
    price: 499900, // ₹4,999.00 — needs ~4% discount to reach the ₹4,800 budget, within the 5% policy cap
    cost: 250000,
    inventory: { quantity: 25, trackInventory: true },
    isActive: true,
    complementaryProducts: [],
    substituteProducts: [],
  });

  await issueAuthorization({
    merchantId: merchant._id,
    customerRef: customer.customerRef,
    allowedMerchantIds: [merchant._id],
    maxAmount: 500000,
    currency: 'INR',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    secret: SECRET,
  });

  const intentProvider = new ScriptedProvider([
    JSON.stringify({
      query: 'wireless headphones',
      maxBudget: 4800, // customer said "₹4,800" — the extractor reports MAJOR units per its own prompt; sanitizeExtractedFields converts this to 480000 minor units
      currency: 'INR',
      preferences: ['long battery life'],
      quantity: null,
    }),
  ]);
  const merchantProvider = new ScriptedProvider([
    JSON.stringify({
      action: 'PROPOSE',
      message: 'Offering the headphones with a small discount to meet your budget.',
      proposal: {
        strategy: 'DISCOUNT',
        lineItems: [{ productId: headphones._id.toString(), quantity: 1 }],
        proposedDiscountPercentage: 4,
        explanation: 'A 4% discount brings this within the stated budget.',
      },
    }),
  ]);
  const buyerProvider = new ScriptedProvider([JSON.stringify({ action: 'ACCEPT', message: 'That works for me.' })]);

  const negotiationOutcome = await runNaturalLanguageNegotiation(
    { customerRef: customer.customerRef, message: 'I want good wireless headphones under ₹4,800 with long battery life' },
    intentProvider,
    buyerProvider,
    merchantProvider,
  );

  assert.strictEqual(negotiationOutcome.kind, 'OFFER_CREATED');
  if (negotiationOutcome.kind !== 'OFFER_CREATED') return;
  assert.ok(negotiationOutcome.offer.finalAmount <= 480000);
  assert.strictEqual(negotiationOutcome.offer.lineItems[0].productId.toString(), headphones._id.toString());

  const { order } = await acceptOffer({ offerId: negotiationOutcome.offer._id, merchantId: merchant._id });
  assert.strictEqual(order.orderStatus, 'CREATED');
  assert.strictEqual(order.amount, negotiationOutcome.offer.finalAmount);

  const provider = new FakeRazorpayOrderProvider();
  const rail = new RazorpayCheckoutPaymentRail(provider);
  const agentPayResult = await initiateAgentPayment({ orderId: order._id, merchantId: merchant._id }, rail);

  const paymentId = `pay_NL_${new Types.ObjectId().toString()}`;
  await processRazorpayWebhookEvent(Buffer.from(paymentCapturedBody(agentPayResult.razorpayOrderId, paymentId, order.amount)));
  await processRazorpayWebhookEvent(Buffer.from(orderPaidBody(agentPayResult.razorpayOrderId, paymentId, order.amount)));

  const confirmed = await Order.findById(order._id);
  assert.strictEqual(confirmed?.orderStatus, 'CONFIRMED');
  assert.strictEqual(confirmed?.paymentStatus, 'CAPTURED');
});
