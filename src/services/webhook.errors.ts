/**
 * Thrown for a validly-signed webhook whose payload is malformed, missing
 * required fields, or refers to a business Order/Payment we cannot resolve —
 * anything the controller must reject instead of acknowledging. `statusCode`
 * lets the controller respond appropriately without inspecting the message.
 */
export class WebhookProcessingError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'WebhookProcessingError';
    this.statusCode = statusCode;
  }
}
