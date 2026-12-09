import {
  RoutingDecision,
  type AutonomyMode,
  type Recommendation,
  type RecommendationResult,
  type RoutingCheck,
} from '@app/shared';

export interface RoutingPolicy {
  /** The recommendation's confidence must be at least this to apply it. */
  minConfidence: number;
  /** An APPROVE is only applied when the overall risk score is below this. */
  maxAutoApproveRisk: number;
}

export const DEFAULT_ROUTING_POLICY: RoutingPolicy = { minConfidence: 0.85, maxAutoApproveRisk: 30 };

/** The only outcomes rules may carry out. A REJECT always needs a person. */
const AUTO_APPLICABLE: ReadonlySet<Recommendation> = new Set(['APPROVE', 'REQUEST_INFO']);

/**
 * Decides whether the supervisor applies a recommendation or refers it to a
 * person. Pure: same input, same answer.
 *
 * These guardrails repeat some of the recommendation agent's own rules on
 * purpose: the AI's output is not trusted to keep a case away from a human.
 */
export function routeRecommendation(
  rec: RecommendationResult,
  mode: AutonomyMode,
  policy: RoutingPolicy = DEFAULT_ROUTING_POLICY,
): RoutingDecision {
  if (mode === 'ALWAYS_HUMAN') {
    const detail = 'Mode ALWAYS_HUMAN: a person approves every case';
    return RoutingDecision.parse({
      action: 'REFER_TO_HUMAN',
      mode,
      checks: [{ name: 'mode_allows_auto_apply', passed: false, detail }],
      reasons: [detail],
    });
  }

  const errored = rec.inputs.filter((i) => i.status === 'ERROR').map((i) => i.agentId);
  const applicable = AUTO_APPLICABLE.has(rec.recommendation);
  const riskOk =
    rec.recommendation !== 'APPROVE' || (rec.riskScore !== null && rec.riskScore < policy.maxAutoApproveRisk);

  const checks: RoutingCheck[] = [
    {
      name: 'mode_allows_auto_apply',
      passed: true,
      detail: 'Mode EXCEPTIONS_ONLY: routine outcomes may be applied by rule',
    },
    {
      name: 'outcome_is_auto_applicable',
      passed: applicable,
      detail: applicable
        ? `${rec.recommendation} can be applied by rule`
        : `${rec.recommendation} needs a person (only APPROVE and REQUEST_INFO are applied by rule)`,
    },
    {
      name: 'no_hard_stop',
      passed: !rec.hardStop,
      detail: rec.hardStop ? 'A hard-stop finding was raised' : 'No hard-stop findings',
    },
    {
      name: 'all_agents_completed',
      passed: errored.length === 0,
      detail:
        errored.length === 0
          ? 'All agents completed'
          : `Agent(s) failed after all retries: ${errored.join(', ')}`,
    },
    {
      name: 'confidence_high_enough',
      passed: rec.confidence >= policy.minConfidence,
      detail: `Confidence ${rec.confidence.toFixed(2)} ${rec.confidence >= policy.minConfidence ? '>=' : '<'} ${policy.minConfidence}`,
    },
    {
      name: 'risk_within_auto_approve_limit',
      passed: riskOk,
      detail:
        rec.recommendation !== 'APPROVE'
          ? 'Not an approval'
          : `Risk score ${rec.riskScore ?? 'unknown'} ${riskOk ? '<' : 'is not below'} ${policy.maxAutoApproveRisk}`,
    },
  ];

  const failed = checks.filter((c) => !c.passed);
  return RoutingDecision.parse({
    action: failed.length === 0 ? 'APPLY' : 'REFER_TO_HUMAN',
    mode,
    checks,
    reasons: failed.map((c) => c.detail),
  });
}
