import { Router } from 'express';
import { createAcceptOfferController } from '../controllers/offer.controller';

const router = Router();

// DEMO-ONLY: same server-controlled merchant context as decision.routes.ts —
// see docs/decision-contract.md §16 for what a production deployment must
// add before this is safe to expose publicly.
router.post('/offers/:offerId/accept', createAcceptOfferController());

export default router;
