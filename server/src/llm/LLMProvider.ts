import type {
  AgentStatus,
  DecisionRule,
  Finding,
  Recommendation,
  RecommendationReason,
  SpecialistAgentId,
} from '@app/shared';

/**
 * The jobs agents ask an LLM to do. Tasks are structured rather than free-text
 * prompts: a real provider turns them into a prompt, while the mock fills
 * templates from the same data.
 */
export type LLMTask =
  | {
      kind: 'summarize_findings';
      agentId: SpecialistAgentId;
      status: AgentStatus;
      findings: Finding[];
      /** Applicant name, used in the narrative. */
      subject: string;
    }
  | {
      kind: 'explain_recommendation';
      recommendation: Recommendation;
      decisionRule: DecisionRule;
      riskScore: number | null;
      reasons: RecommendationReason[];
    };

export interface LLMRequest {
  task: LLMTask;
  /** Same seed + same task => same response (for the mock). */
  seed: string;
}

export interface LLMCallOptions {
  /** Abort the call, e.g. on agent timeout. */
  signal?: AbortSignal;
  /** Receives the text in chunks as it is "generated", for live UI streaming. */
  onToken?: (chunk: string) => void;
}

export interface LLMResponse {
  text: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
}

export interface LLMProvider {
  readonly model: string;
  complete(request: LLMRequest, options?: LLMCallOptions): Promise<LLMResponse>;
}

export type LLMErrorCode = 'INJECTED_FAILURE' | 'ABORTED' | 'PROVIDER_ERROR';

export class LLMError extends Error {
  constructor(
    message: string,
    readonly code: LLMErrorCode,
  ) {
    super(message);
    this.name = 'LLMError';
  }
}
