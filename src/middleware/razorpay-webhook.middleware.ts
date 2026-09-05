import { NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import { env } from '../config/env.config';
import { ApiErrorResponse } from '../types';

const SIGNATURE_HEADER = 'x-razorpay-signature';

export function verifyRazorpayWebhookSignature(
  req: Request,
  res: Response<ApiErrorResponse>,
  next: NextFunction,
): void {
  const signature = req.headers[SIGNATURE_HEADER];

  if (typeof signature !== 'string' || signature.length === 0) {
    res.status(400).json({ success: false, message: 'Missing Razorpay webhook signature' });
    return;
  }

  const rawBody = req.body;
  if (!Buffer.isBuffer(rawBody) && typeof rawBody !== 'string') {
    res.status(400).json({ success: false, message: 'Invalid Razorpay webhook payload' });
    return;
  }

  const expectedSignature = crypto
    .createHmac('sha256', env.razorpayWebhookSecret)
    .update(rawBody)
    .digest('hex');

  if (!signaturesMatch(expectedSignature, signature)) {
    res.status(400).json({ success: false, message: 'Invalid Razorpay webhook signature' });
    return;
  }

  next();
}

function signaturesMatch(expected: string, received: string): boolean {
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const receivedBuffer = Buffer.from(received, 'utf8');

  // timingSafeEqual throws on length mismatch, so compare lengths first —
  // this length check alone leaks no more than the signature length already does.
  if (expectedBuffer.length !== receivedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
}
