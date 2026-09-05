/**
 * The minimal seam between the commercial agent orchestrator and whichever
 * LLM vendor actually answers a proposal request — see
 * docs/decision-contract.md §13's Stage A implementation notes. Deliberately
 * provider-agnostic: no vendor-specific message format, no SDK types. A
 * concrete provider (e.g. wrapping a specific vendor's SDK) implements
 * `LlmProvider` and is passed into `proposeCommercialDecision` — swapping
 * providers never touches the Candidate Matcher or Validator.
 */
export interface LlmCompletionRequest {
  systemPrompt: string;
  userPrompt: string;
}

/**
 * `raw` is untrusted text — never assumed to already be valid JSON or to
 * match the AgentProposal shape. Parsing/validation happens in
 * agent-proposal-parser.service.ts, not here.
 */
export interface LlmCompletionResult {
  raw: string;
}

export interface LlmProvider {
  complete(request: LlmCompletionRequest): Promise<LlmCompletionResult>;
}
