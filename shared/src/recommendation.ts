import { z } from 'zod';
import { AgentStatus, FindingCode, Severity, SpecialistAgentId } from './agent.js';

export const Recommendation = z.enum(['APPROVE', 'REJECT', 'REQUEST_INFO', 'ESCALATE']);
export type Recommendation = z.infer<typeof Recommendation>;

/** Which rule of the decision matrix produced the recommendation. */
export const DecisionRule = z.enum([
  'HARD_STOP',
  'AGENT_ERROR',
  'HIGH_SEVERITY',
  'HIGH_RISK',
  'MISSING_INFO',
  'LOW_RISK',
  'DEFAULT_ESCALATE',
]);
export type DecisionRule = z.infer<typeof DecisionRule>;

/** Each decision rule always leads to the same recommendation. */
export const RULE_RECOMMENDATION: Record<DecisionRule, Recommendation> = {
  HARD_STOP: 'REJECT',
  AGENT_ERROR: 'ESCALATE',
  HIGH_SEVERITY: 'ESCALATE',
  HIGH_RISK: 'ESCALATE',
  MISSING_INFO: 'REQUEST_INFO',
  LOW_RISK: 'APPROVE',
  DEFAULT_ESCALATE: 'ESCALATE',
};

/**
 * One thing that drove the recommendation. `code` and `severity` are null for
 * reasons that do not come from a single finding (an agent error, the overall
 * risk score, low confidence).
 */
export const RecommendationReason = z.object({
  agentId: SpecialistAgentId,
  code: FindingCode.nullable(),
  severity: Severity.nullable(),
  message: z.string().min(1),
});
export type RecommendationReason = z.infer<typeof RecommendationReason>;

export const RecommendationResult = z
  .object({
    agentId: z.literal('recommendation'),
    recommendation: Recommendation,
    decisionRule: DecisionRule,
    /** Overall 0–100 risk; null when the risk agent did not complete. */
    riskScore: z.number().min(0).max(100).nullable(),
    confidence: z.number().min(0).max(1),
    /** True when any specialist raised a hard-stop finding. */
    hardStop: z.boolean(),
    reasons: z.array(RecommendationReason),
    /** Narrative from the LLM, or a plain fallback if the LLM call failed. */
    rationale: z.string().min(1),
    rationaleSource: z.enum(['llm', 'fallback']),
    /** The specialist results this recommendation was based on. */
    inputs: z.array(
      z.object({ agentId: SpecialistAgentId, status: AgentStatus, confidence: z.number().min(0).max(1) }),
    ),
    durationMs: z.number().int().nonnegative(),
  })
  .superRefine((r, ctx) => {
    if (RULE_RECOMMENDATION[r.decisionRule] !== r.recommendation) {
      ctx.addIssue({
        code: 'custom',
        path: ['recommendation'],
        message: `Rule ${r.decisionRule} must lead to ${RULE_RECOMMENDATION[r.decisionRule]}`,
      });
    }
  });
export type RecommendationResult = z.infer<typeof RecommendationResult>;
