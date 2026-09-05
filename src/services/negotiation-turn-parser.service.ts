import { parseAgentProposal } from './agent-proposal-parser.service';
import { NegotiationActor, NegotiationTurn, NegotiationTurnAction } from '../types/negotiation.types';

const VALID_ACTIONS: readonly NegotiationTurnAction[] = ['PROPOSE', 'ACCEPT', 'WALK_AWAY'];
const MAX_MESSAGE_LENGTH = 2000;

export interface NegotiationTurnParseSuccess {
  ok: true;
  turn: NegotiationTurn;
}

export interface NegotiationTurnParseFailure {
  ok: false;
  error: string;
}

export type NegotiationTurnParseResult = NegotiationTurnParseSuccess | NegotiationTurnParseFailure;

function fail(error: string): NegotiationTurnParseFailure {
  return { ok: false, error };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNegotiationTurnAction(value: unknown): value is NegotiationTurnAction {
  return typeof value === 'string' && (VALID_ACTIONS as readonly string[]).includes(value);
}

/**
 * Parses and validates the raw, untrusted text either the Buyer or Merchant
 * Agent returns for one negotiation turn — see docs/decision-contract.md
 * §19.3/§19.6. `actor` is supplied by the caller (which side we just asked),
 * never read from the untrusted response itself.
 *
 * Reuses parseAgentProposal's exact field-by-field validation for the
 * embedded `proposal` — by re-serializing that one sub-object and delegating
 * — rather than re-deriving the same allow-list logic a second time. This
 * means a hallucinated trusted field (finalAmount, unitPrice, policyPassed,
 * ...) inside `proposal` is dropped exactly as it already is for the
 * single-shot Merchant Agent (§13.6), with zero duplicated logic.
 */
export function parseNegotiationTurn(raw: string, actor: NegotiationActor): NegotiationTurnParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail('Response is not valid JSON.');
  }

  if (!isPlainObject(parsed)) {
    return fail('Response must be a JSON object matching the NegotiationTurn schema.');
  }

  if (!isNegotiationTurnAction(parsed.action)) {
    return fail('Missing or invalid "action" — must be one of PROPOSE, ACCEPT, WALK_AWAY.');
  }
  const action = parsed.action;

  if (typeof parsed.message !== 'string' || parsed.message.trim().length === 0) {
    return fail('Missing or empty "message".');
  }
  if (parsed.message.length > MAX_MESSAGE_LENGTH) {
    return fail(`"message" exceeds the maximum length of ${MAX_MESSAGE_LENGTH} characters.`);
  }
  const message = parsed.message;

  if (action === 'PROPOSE') {
    if (parsed.proposal === undefined) {
      return fail('"proposal" is required when action is PROPOSE.');
    }
    const proposalResult = parseAgentProposal(JSON.stringify(parsed.proposal));
    if (!proposalResult.ok) {
      return fail(`Invalid "proposal": ${proposalResult.error}`);
    }
    return { ok: true, turn: { actor, action: 'PROPOSE', proposal: proposalResult.proposal, message } };
  }

  if (parsed.proposal !== undefined) {
    return fail(`"proposal" must not be present when action is ${action}.`);
  }

  return { ok: true, turn: { actor, action, message } };
}
