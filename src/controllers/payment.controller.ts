import { NextFunction, Request, Response } from 'express';
import { processRazorpayWebhookEvent } from '../services/razorpay-webhook.service';
import { WebhookProcessingError } from '../services/webhook.errors';
import { ApiErrorResponse, ApiSuccessResponse } from '../types';

/**
 * Thin by design: signature verification already ran (see
 * razorpay-webhook.middleware.ts); this only dispatches to the webhook
 * service and translates its outcome into the HTTP response. Razorpay treats
 * any non-2xx as "retry later", so a validly-signed-but-unprocessable payload
 * must still get a deliberate 4xx here rather than an unhandled 500.
 */
export async function handleRazorpayWebhook(
  req: Request,
  res: Response<ApiSuccessResponse<null> | ApiErrorResponse>,
  next: NextFunction,
): Promise<void> {
  try {
    await processRazorpayWebhookEvent(req.body as Buffer);
    res.status(200).json({ success: true, data: null });
  } catch (err) {
    if (err instanceof WebhookProcessingError) {
      res.status(err.statusCode).json({ success: false, message: err.message });
      return;
    }
    next(err);
  }
}
