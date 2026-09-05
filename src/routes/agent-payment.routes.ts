import { Router } from 'express';
import { createAgentPaymentController } from '../controllers/agent-payment.controller';

const router = Router();

// The agentic payment path — separate from POST /orders/:orderId/payment
// (razorpay-order.routes.ts), which remains the human Checkout path. Reads
// nothing from the request body; every economic value comes from the
// persisted Order/Offer/PaymentAuthorization. See docs/decision-contract.md's
// agentic payment section.
router.post('/orders/:orderId/agent-pay', createAgentPaymentController());

export default router;
