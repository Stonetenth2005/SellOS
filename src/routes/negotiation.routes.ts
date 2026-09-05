import { NextFunction, Request, Response, Router } from 'express';
import { createNegotiationController } from '../controllers/negotiation.controller';
import { createNaturalLanguageNegotiationController } from '../controllers/natural-language-negotiation.controller';

const router = Router();

const structuredController = createNegotiationController();
const naturalLanguageController = createNaturalLanguageNegotiationController();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Backward-compatible extension of POST /negotiations (docs/decision-contract.md's
 * natural-language intent section): a body carrying `requestedItems` is
 * ALWAYS routed to the existing, unmodified structured controller —
 * `message` is irrelevant if present alongside it. Only a body with no
 * `requestedItems` but a `message` is routed to the new natural-language
 * controller. Anything else (including a malformed/empty body) falls
 * through to the existing structured controller, which already produces the
 * correct 400 for that case — existing callers see byte-for-byte the same
 * behavior as before this endpoint was extended.
 */
function dispatchNegotiation(req: Request, res: Response, next: NextFunction): void {
  const body = req.body;
  const looksStructured = isPlainObject(body) && body.requestedItems !== undefined;
  const looksNaturalLanguage = isPlainObject(body) && !looksStructured && typeof body.message === 'string';

  if (looksNaturalLanguage) {
    void naturalLanguageController(req, res, next);
    return;
  }
  void structuredController(req, res, next);
}

// DEMO-ONLY: same server-controlled merchant context as decision.routes.ts —
// see docs/decision-contract.md §16 for what a production deployment must
// add before this is safe to expose publicly.
router.post('/negotiations', dispatchNegotiation);

export default router;
