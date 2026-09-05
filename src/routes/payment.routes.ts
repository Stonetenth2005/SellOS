import { Router, raw } from 'express';
import { verifyRazorpayWebhookSignature } from '../middleware/razorpay-webhook.middleware';
import { handleRazorpayWebhook } from '../controllers/payment.controller';

const router = Router();

// express.raw() preserves the exact request bytes on req.body for HMAC verification —
// applied only to this route, not globally, so the rest of the app keeps JSON parsing.
router.post('/webhook', raw({ type: '*/*' }), verifyRazorpayWebhookSignature, handleRazorpayWebhook);

export default router;
