import path from 'node:path';
import express, { Express } from 'express';
import routes from '../routes';
import paymentRoutes from '../routes/payment.routes';
import { requestLogger } from '../middleware/request-logger.middleware';
import { notFoundHandler } from '../middleware/not-found.middleware';
import { errorHandler } from '../middleware/error-handler.middleware';

export function createApp(): Express {
  const app = express();

  // Mounted before express.json() so the webhook route's raw-body parser (see
  // payment.routes.ts) sees the untouched request stream — global JSON parsing
  // must never run ahead of it, or the exact bytes Razorpay signed would be lost.
  app.use('/api/payments', paymentRoutes);

  app.use(express.json());
  app.use(requestLogger);

  // Barebones static demo page (public/demo.html) for a manual, real Razorpay
  // TEST Checkout run — see docs/decision-contract.md's demo-checkout notes.
  // Not the final UI; served as-is, no build step.
  app.use(express.static(path.join(__dirname, '../../public')));

  app.use(routes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
