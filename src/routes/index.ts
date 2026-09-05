import { Router } from 'express';
import healthRoutes from './health.routes';
import decisionRoutes from './decision.routes';
import offerRoutes from './offer.routes';
import razorpayOrderRoutes from './razorpay-order.routes';
import negotiationRoutes from './negotiation.routes';
import orderRoutes from './order.routes';
import paymentAuthorizationRoutes from './payment-authorization.routes';
import agentPaymentRoutes from './agent-payment.routes';
import merchantRoutes from './merchant.routes';

const router = Router();

router.use(healthRoutes);
router.use(decisionRoutes);
router.use(offerRoutes);
router.use(razorpayOrderRoutes);
router.use(negotiationRoutes);
router.use(orderRoutes);
router.use(paymentAuthorizationRoutes);
router.use(agentPaymentRoutes);
router.use(merchantRoutes);

export default router;
