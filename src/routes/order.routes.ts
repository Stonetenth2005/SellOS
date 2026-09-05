import { Router } from 'express';
import { createGetOrderController } from '../controllers/order.controller';

const router = Router();

// DEMO-ONLY: same server-controlled merchant context as every other route
// in this contract — see docs/decision-contract.md §16.
router.get('/orders/:orderId', createGetOrderController());

export default router;
