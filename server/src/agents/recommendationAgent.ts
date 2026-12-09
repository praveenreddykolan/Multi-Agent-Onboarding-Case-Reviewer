import {
  RecommendationResult,
  RULE_RECOMMENDATION,
  SEVERITY_RANK,
  SpecialistAgentId,
  type DecisionRule,
  type Finding,
  type FindingCode,
  type RecommendationReason,
  type Severity,
} from '@app/shared';
import type { RecommendationAgent, RecommendationInput, RecommendationPolicy } from './types.js';
import { clamp } from './util.js';

export const DEFAULT_RECOMMENDATION_POLICY: RecommendationPolicy = {
  approveMaxRisk: 30,
  escalateMinRisk: 70,
  approveMinConfidence: 0.85,
};

/** Problems the applicant can fix by sending documents: these ask for info instead of escalating. */
export const REQUEST_INFO_CODES: ReadonlySet<FindingCode> = new Set([
  'DOC_MISSING',
  'DOC_EXPIRED',
  'DOC_STALE',
  'DOC_FIELD_MISSING',
]);

/** Points the document and identity findings add on top of the risk agent's score. */
const RISK_BUMP: Record<Severity, number> = { info: 0, low: 2, medium: 5, high: 15, critical: 30 };

type TaggedFinding = Finding & { agentId: SpecialistAgentId };

const toReason = (f: TaggedFinding): RecommendationReason => ({
  agentId: f.agentId,
  code: f.code,
  severity: f.severity,
  message: f.message,
});

/**
 * Turns the three specialist results into a recommendation. It never sees the
 * case: only the agents' statuses, findings, confidences and risk score.
 *
 * Decision matrix, first match wins:
 * 1. any hard-stop finding                                    -> REJECT
 * 2. any agent ERROR                                          -> ESCALATE
 * 3. any high/critical finding the applicant cannot fix       -> ESCALATE
 * 4. overall risk >= escalateMinRisk                          -> ESCALATE
 * 5. any missing/expired/stale document or unreadable field   -> REQUEST_INFO
 * 6. risk < approveMaxRisk, only info/low findings,
 *    every confidence >= approveMinConfidence                 -> APPROVE
 * 7. otherwise                                                -> ESCALATE
 */
export const recommendationAgent: RecommendationAgent = {
  id: 'recommendation',

  async run(input: RecommendationInput): Promise<RecommendationResult> {
    const started = performance.now();
    const policy = input.policy ?? DEFAULT_RECOMMENDATION_POLICY;
    const results = SpecialistAgentId.options.map((id) => {
      const r = input.results[id];
      if (!r || r.agentId !== id) throw new Error(`Missing or mismatched result for agent "${id}"`);
      return r;
    });

    const errored = results.filter((r) => r.status === 'ERROR');
    const findings: TaggedFinding[] = results
      .flatMap((r) => r.findings.map((f) => ({ ...f, agentId: r.agentId })))
      .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);

    const risk = input.results.risk;
    const riskScore =
      risk.status === 'ERROR' || risk.riskScore === undefined
        ? null
        : clamp(
            risk.riskScore +
              findings.filter((f) => f.agentId !== 'risk').reduce((sum, f) => sum + RISK_BUMP[f.severity], 0),
            0,
            100,
          );
    const confidence = errored.length > 0 ? 0 : Math.min(...results.map((r) => r.confidence));

    const hardStops = findings.filter((f) => f.hardStop);
    const blocking = findings.filter(
      (f) => SEVERITY_RANK[f.severity] >= SEVERITY_RANK.high && !REQUEST_INFO_CODES.has(f.code),
    );
    const fixable = findings.filter((f) => REQUEST_INFO_CODES.has(f.code));

    let decisionRule: DecisionRule;
    let reasons: RecommendationReason[];
    if (hardStops.length > 0) {
      decisionRule = 'HARD_STOP';
      reasons = hardStops.map(toReason);
    } else if (errored.length > 0) {
      decisionRule = 'AGENT_ERROR';
      reasons = errored.map((r) => ({
        agentId: r.agentId,
        code: null,
        severity: null,
        message: `The ${r.agentId} agent did not complete (${r.error ?? 'unknown error'})`,
      }));
    } else if (blocking.length > 0) {
      decisionRule = 'HIGH_SEVERITY';
      reasons = blocking.map(toReason);
    } else if (riskScore !== null && riskScore >= policy.escalateMinRisk) {
      decisionRule = 'HIGH_RISK';
      reasons = [
        {
          agentId: 'risk',
          code: null,
          severity: null,
          message: `Overall risk score ${riskScore} is at or above the ${policy.escalateMinRisk} escalation threshold`,
        },
        ...findings.filter((f) => f.severity !== 'info').map(toReason),
      ];
    } else if (fixable.length > 0) {
      decisionRule = 'MISSING_INFO';
      reasons = fixable.map(toReason);
    } else {
      const notMinor = findings.filter((f) => SEVERITY_RANK[f.severity] > SEVERITY_RANK.low);
      const lowConfidence = results.filter((r) => r.confidence < policy.approveMinConfidence);
      const riskTooHigh = riskScore === null || riskScore >= policy.approveMaxRisk;
      if (notMinor.length === 0 && lowConfidence.length === 0 && !riskTooHigh) {
        decisionRule = 'LOW_RISK';
        reasons = findings.filter((f) => f.severity !== 'info').map(toReason);
      } else {
        decisionRule = 'DEFAULT_ESCALATE';
        reasons = [
          ...notMinor.map(toReason),
          ...lowConfidence.map((r) => ({
            agentId: r.agentId,
            code: null,
            severity: null,
            message: `The ${r.agentId} agent's confidence (${r.confidence.toFixed(2)}) is below ${policy.approveMinConfidence}`,
          })),
          ...(riskTooHigh
            ? [
                {
                  agentId: 'risk' as const,
                  code: null,
                  severity: null,
                  message: `Overall risk score ${riskScore} is not below the ${policy.approveMaxRisk} auto-approve limit`,
                },
              ]
            : []),
        ];
      }
    }

    const recommendation = RULE_RECOMMENDATION[decisionRule];
    let rationale: string;
    let rationaleSource: 'llm' | 'fallback';
    try {
      const llm = await input.llm.complete(
        {
          seed: `${input.seed}|recommendation`,
          task: { kind: 'explain_recommendation', recommendation, decisionRule, riskScore, reasons },
        },
        { signal: input.signal, onToken: input.onToken },
      );
      rationale = llm.text;
      rationaleSource = 'llm';
    } catch {
      // The decision never depends on the LLM, so a failed explanation only loses the prose.
      rationale = [
        `Recommendation: ${recommendation} (rule ${decisionRule}).`,
        ...reasons.map((r) => `${r.agentId}: ${r.message}.`),
        riskScore === null ? 'No risk score available.' : `Risk score ${riskScore}/100.`,
      ].join(' ');
      rationaleSource = 'fallback';
    }

    return RecommendationResult.parse({
      agentId: 'recommendation',
      recommendation,
      decisionRule,
      riskScore,
      confidence,
      hardStop: hardStops.length > 0,
      reasons,
      rationale,
      rationaleSource,
      inputs: results.map((r) => ({ agentId: r.agentId, status: r.status, confidence: r.confidence })),
      durationMs: Math.round(performance.now() - started),
    });
  },
};
