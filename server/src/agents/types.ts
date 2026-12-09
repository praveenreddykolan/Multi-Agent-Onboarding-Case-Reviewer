import type {
  AgentResult,
  FindingInput,
  OnboardingCase,
  RecommendationResult,
  SpecialistAgentId,
} from '@app/shared';
import type { LLMProvider } from '../llm/index.js';
import type { ReferenceData } from './referenceData.js';

/** Everything a specialist agent may look at. */
export interface SpecialistContext {
  case: OnboardingCase;
  reference: ReferenceData;
  llm: LLMProvider;
  /** "Today", injected so results are reproducible. */
  now: Date;
  /** Base seed for the LLM, e.g. `${caseId}|${runId}`. */
  seed: string;
  /** 1 for the first try; the supervisor passes 2 on retry. */
  attempt?: number;
  signal?: AbortSignal;
  onToken?: (chunk: string) => void;
}

/** What an agent's rule checks produce, before the LLM writes the summary. */
export interface RuleOutcome {
  findings: FindingInput[];
  confidence: number;
  riskScore?: number;
}

export interface SpecialistAgent {
  readonly id: SpecialistAgentId;
  run(ctx: SpecialistContext): Promise<AgentResult>;
}

/** The three specialist results, keyed by agent. */
export type SpecialistResults = Record<SpecialistAgentId, AgentResult>;

export interface RecommendationPolicy {
  /** APPROVE needs an overall risk score below this. */
  approveMaxRisk: number;
  /** ESCALATE when the overall risk score is at or above this. */
  escalateMinRisk: number;
  /** APPROVE needs every agent's confidence at or above this. */
  approveMinConfidence: number;
}

/**
 * Input of the recommendation agent. It deliberately has no access to the
 * case: it decides only from what the specialist agents reported.
 */
export interface RecommendationInput {
  results: SpecialistResults;
  llm: LLMProvider;
  seed: string;
  policy?: RecommendationPolicy;
  signal?: AbortSignal;
  onToken?: (chunk: string) => void;
}

export interface RecommendationAgent {
  readonly id: 'recommendation';
  run(input: RecommendationInput): Promise<RecommendationResult>;
}
