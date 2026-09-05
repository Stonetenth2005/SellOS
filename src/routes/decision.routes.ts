import { Router } from 'express';
import { createCommercialDecisionController } from '../controllers/decision.controller';

const router = Router();

// DEMO-ONLY: no authentication guards this route — every caller resolves to
// the same server-configured DEMO_MERCHANT_ID. See
// docs/decision-contract.md §16 for why, and what a production deployment
// must add before this is safe to expose publicly.
router.post('/decisions', createCommercialDecisionController());

export default router;
