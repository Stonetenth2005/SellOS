import { Router } from 'express';
import { createInitiatePaymentController } from '../controllers/razorpay-order.controller';

const router = Router();

// DEMO-ONLY: same server-controlled merchant context as decision.routes.ts/
// offer.routes.ts — see docs/decision-contract.md §16 for what a production
// deployment must add before this is safe to expose publicly.
router.post('/orders/:orderId/payment', createInitiatePaymentController());

export default router;
