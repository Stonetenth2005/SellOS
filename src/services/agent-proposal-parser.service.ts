import { Types } from 'mongoose';
import { STRATEGIES, Strategy } from '../models/shared/enums';
import { AgentEstimate, AgentProposal, AgentProposalLineItem } from '../types/decision-contract.types';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const MAX_EXPLANATION_LENGTH = 2000;

export interface AgentProposalParseSuccess {
  ok: true;
  proposal: AgentProposal;
}

export interface AgentProposalParseFailure {
  ok: false;
  error: string;
}

export type AgentProposalParseResult = AgentProposalParseSuccess | AgentProposalParseFailure;

function fail(error: string): AgentProposalParseFailure {
  return { ok: false, error };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseStrategy(value: unknown): Strategy | undefined {
  return typeof value === 'string' && (STRATEGIES as readonly string[]).includes(value) ? (value as Strategy) : undefined;
}

function parseLineItems(value: unknown): AgentProposalLineItem[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const seen = new Set<string>();
  const lineItems: AgentProposalLineItem[] = [];

  for (const entry of value) {
    if (!isPlainObject(entry)) {
      return undefined;
    }

    const { productId, quantity } = entry;
    if (typeof productId !== 'string' || !OBJECT_ID_PATTERN.test(productId)) {
      return undefined;
    }
    if (!Number.isInteger(quantity) || (quantity as number) <= 0) {
      return undefined;
    }
    if (seen.has(productId)) {
      return undefined; // duplicate product id within the same proposal
    }
    seen.add(productId);

    lineItems.push({ productId: new Types.ObjectId(productId), quantity: quantity as number });
  }

  return lineItems;
}

function parseAgentEstimate(value: unknown): { estimate: AgentEstimate | undefined; valid: boolean } {
  if (value === undefined) {
    return { estimate: undefined, valid: true };
  }
  if (!isPlainObject(value)) {
    return { estimate: undefined, valid: false };
  }

  const estimate: AgentEstimate = {};
  for (const key of ['expectedRevenue', 'expectedMarginAmount', 'expectedMarginPercent'] as const) {
    if (value[key] === undefined) {
      continue;
    }
    if (!isFiniteNumber(value[key])) {
      return { estimate: undefined, valid: false };
    }
    estimate[key] = value[key] as number;
  }

  return { estimate, valid: true };
}

/**
 * Parses and validates the raw, untrusted text an LLM provider returns into
 * a structured AgentProposal — see docs/decision-contract.md §13.3/§13.5.
 * Never parses arbitrary natural language; the response must already be a
 * JSON object matching the AgentProposal shape, or this fails.
 *
 * Security property: the returned AgentProposal is built field-by-field from
 * an explicit allow-list — the raw parsed JSON is never spread/cast into the
 * result. Any extra fields the model includes (e.g. a hallucinated
 * `finalAmount`, `unitPrice`, or `policyPassed`) are silently dropped, never
 * carried downstream — see docs/decision-contract.md §13.6's trust boundary.
 */
export function parseAgentProposal(raw: string): AgentProposalParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail('Response is not valid JSON.');
  }

  if (!isPlainObject(parsed)) {
    return fail('Response must be a JSON object matching the AgentProposal schema.');
  }

  const strategy = parseStrategy(parsed.strategy);
  if (!strategy) {
    return fail('Missing or invalid "strategy" — must be one of the known Strategy values.');
  }

  const lineItems = parseLineItems(parsed.lineItems);
  if (!lineItems) {
    return fail('Missing or invalid "lineItems" — must be an array of { productId, quantity } with unique, valid product ids and positive integer quantities.');
  }

  if (parsed.proposedDiscountPercentage !== undefined && !isFiniteNumber(parsed.proposedDiscountPercentage)) {
    return fail('"proposedDiscountPercentage" must be a number when present.');
  }

  const { estimate, valid: estimateValid } = parseAgentEstimate(parsed.agentEstimate);
  if (!estimateValid) {
    return fail('"agentEstimate" fields must be numbers when present.');
  }

  if (typeof parsed.explanation !== 'string' || parsed.explanation.trim().length === 0) {
    return fail('Missing or empty "explanation".');
  }
  if (parsed.explanation.length > MAX_EXPLANATION_LENGTH) {
    return fail(`"explanation" exceeds the maximum length of ${MAX_EXPLANATION_LENGTH} characters.`);
  }

  const proposal: AgentProposal = {
    strategy,
    lineItems,
    explanation: parsed.explanation,
    ...(parsed.proposedDiscountPercentage !== undefined
      ? { proposedDiscountPercentage: parsed.proposedDiscountPercentage as number }
      : {}),
    ...(estimate !== undefined ? { agentEstimate: estimate } : {}),
  };

  return { ok: true, proposal };
}
