import { AccumulatedIntentFields, CustomerIntent } from '../types/customer-intent.types';

const MAX_QUERY_LENGTH = 200;
const MAX_PREFERENCE_COUNT = 5;
const MAX_PREFERENCE_LENGTH = 100;
const MAX_QUANTITY = 100;
// ₹10,00,000 in paise — a generous but bounded ceiling; anything above this
// is treated as an LLM hallucination/typo, never trusted, per the
// "reject absurdly large numeric values" requirement.
const MAX_BUDGET_MINOR_UNITS = 100_000_000;
const CURRENCY_PATTERN = /^[A-Za-z]{3}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeQuery(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_QUERY_LENGTH) {
    return undefined;
  }
  return trimmed;
}

/**
 * The extractor's system prompt (customer-intent-extractor.service.ts)
 * instructs the LLM to report the budget in the customer's own MAJOR
 * currency unit (e.g. 4800 for "₹4,800") — this is the one place that
 * converts it into the minor-unit representation every other monetary
 * field in the system uses (Product.price, Offer.finalAmount, Order.amount,
 * PaymentAuthorization.maxAmount, ...). A fractional major-unit amount
 * (e.g. 4800.5 for "₹4,800.50") is legitimate and rounds to the nearest
 * minor unit — found and fixed via live end-to-end validation against a
 * real LLM call, which surfaced that this used to pass the raw number
 * through unconverted.
 */
function sanitizeMaxBudget(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  const minorUnits = Math.round(value * 100);
  if (minorUnits <= 0 || minorUnits > MAX_BUDGET_MINOR_UNITS) {
    return undefined;
  }
  return minorUnits;
}

function sanitizeCurrency(value: unknown): string | undefined {
  if (typeof value !== 'string' || !CURRENCY_PATTERN.test(value)) {
    return undefined;
  }
  return value.toUpperCase();
}

function sanitizeQuantity(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return undefined;
  }
  if (value <= 0 || value > MAX_QUANTITY) {
    return undefined;
  }
  return value;
}

function sanitizePreferences(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const cleaned = value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry.length <= MAX_PREFERENCE_LENGTH)
    .slice(0, MAX_PREFERENCE_COUNT);
  return cleaned.length > 0 ? cleaned : undefined;
}

/**
 * Deterministically validates and bounds ONE turn's worth of raw fields
 * extracted by the LLM — an explicit allow-list, mirroring
 * agent-proposal-parser.service.ts's trust boundary exactly. Any field that
 * fails validation is silently dropped (never propagated, never crashes) —
 * the caller treats a dropped field as "not yet provided", which naturally
 * routes back through NEEDS_CLARIFICATION rather than smuggling an unsafe
 * value into the commerce pipeline. Unknown/extra keys (e.g. a hallucinated
 * `productId` or `finalAmount`) are never read at all.
 */
export function sanitizeExtractedFields(raw: unknown): AccumulatedIntentFields {
  if (!isPlainObject(raw)) {
    return {};
  }

  const query = sanitizeQuery(raw.query);
  const maxBudget = sanitizeMaxBudget(raw.maxBudget);
  const currency = sanitizeCurrency(raw.currency);
  const quantity = sanitizeQuantity(raw.quantity);
  const preferences = sanitizePreferences(raw.preferences);

  return {
    ...(query !== undefined ? { query } : {}),
    ...(maxBudget !== undefined ? { maxBudget } : {}),
    ...(currency !== undefined ? { currency } : {}),
    ...(preferences !== undefined ? { preferences } : {}),
    ...(quantity !== undefined ? { quantity } : {}),
  };
}

/**
 * Merges a newly-sanitized turn's fields into whatever was already gathered —
 * new values fill in gaps or update what changed; nothing already known is
 * lost. The conversation is never restarted (STEP 5's requirement).
 */
export function mergeIntentFields(
  previous: AccumulatedIntentFields | undefined,
  extracted: AccumulatedIntentFields,
): AccumulatedIntentFields {
  return { ...previous, ...extracted };
}

/**
 * The sole deterministic authority on READY vs NEEDS_CLARIFICATION — the
 * LLM never decides this itself (it only ever reports raw fields). `query`
 * and `maxBudget` are the two fields the EXISTING negotiation pipeline
 * genuinely cannot proceed without (BuyerIntent.maxTotalAmount has no
 * default, and there is no product to search for without a query) — nothing
 * else ever blocks progress. `currency`/`preferences`/`quantity` default
 * silently (INR / [] / 1) rather than triggering a clarification round for a
 * field the pipeline doesn't strictly require.
 */
export function resolveCustomerIntent(fields: AccumulatedIntentFields): CustomerIntent {
  if (!fields.query) {
    return {
      status: 'NEEDS_CLARIFICATION',
      missing: ['query'],
      question: 'What are you looking for today?',
      partial: fields,
    };
  }

  if (fields.maxBudget === undefined) {
    return {
      status: 'NEEDS_CLARIFICATION',
      missing: ['maxBudget'],
      question: `What's your approximate budget for the ${fields.query}?`,
      partial: fields,
    };
  }

  return {
    status: 'READY',
    query: fields.query,
    maxBudget: fields.maxBudget,
    currency: fields.currency ?? 'INR',
    preferences: fields.preferences ?? [],
    quantity: fields.quantity ?? 1,
  };
}
