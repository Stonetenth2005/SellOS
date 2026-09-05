/**
 * The natural-language customer intent layer's own types — see
 * docs/decision-contract.md's natural-language intent section. Deliberately
 * separate from BuyerIntent (negotiation.types.ts): `CustomerIntent` is
 * conversational/free-text-derived and always passes through deterministic
 * validation before any of its fields reach the existing negotiation
 * pipeline; `BuyerIntent.maxTotalAmount` remains the pipeline's own trusted
 * input, populated FROM a validated CustomerIntent, never replaced by it.
 */

/** Every field the LLM extractor may report — each independently optional; never invented, never assumed. */
export interface AccumulatedIntentFields {
  query?: string;
  maxBudget?: number;
  currency?: string;
  preferences?: string[];
  quantity?: number;
}

export interface ReadyCustomerIntent {
  status: 'READY';
  query: string;
  maxBudget: number;
  currency: string;
  preferences: string[];
  quantity: number;
}

export interface ClarificationNeededIntent {
  status: 'NEEDS_CLARIFICATION';
  missing: string[];
  question: string;
  /** Everything gathered so far — the client echoes this back as `previousIntent` on the next turn. */
  partial: AccumulatedIntentFields;
}

export type CustomerIntent = ReadyCustomerIntent | ClarificationNeededIntent;
