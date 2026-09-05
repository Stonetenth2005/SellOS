import { Router } from 'express';
import {
  createRegisterMerchantController,
  createUpdateMerchantPolicyController,
  createAddProductController,
  createGetMerchantDashboardController,
  createGetMerchantActivityController,
} from '../controllers/merchant.controller';

const router = Router();

// DEMO-ONLY: no authentication — see docs/decision-contract.md §16 for what a
// production deployment must add before this is safe to expose publicly.
// This is the Merchant Console's backend surface (§26): register a store,
// manage its catalogue/policy, and read its own activity log. None of this
// touches negotiation/payment/authorization logic.
router.post('/merchants', createRegisterMerchantController());
router.get('/merchants/:merchantId', createGetMerchantDashboardController());
router.patch('/merchants/:merchantId/policy', createUpdateMerchantPolicyController());
router.post('/merchants/:merchantId/products', createAddProductController());
router.get('/merchants/:merchantId/activity', createGetMerchantActivityController());

export default router;
