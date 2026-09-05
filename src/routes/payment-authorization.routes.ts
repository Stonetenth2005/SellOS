import { Router } from 'express';
import { createIssueAuthorizationController, createGetActiveAuthorizationController } from '../controllers/payment-authorization.controller';

const router = Router();

// DEMO-ONLY: same server-controlled merchant context as decision.routes.ts/
// offer.routes.ts — see docs/decision-contract.md §16 for what a production
// deployment must add before this is safe to expose publicly. This is the
// "human authorization" endpoint — it records a spending CONSTRAINT and never
// talks to Razorpay.
router.post('/customers/:customerRef/authorizations', createIssueAuthorizationController());
router.get('/customers/:customerRef/authorizations/active', createGetActiveAuthorizationController());

export default router;
