import { RecommendationResult } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { routeRecommendation } from '../src/orchestration/index.js';

const rec = (over: Partial<RecommendationResult> = {}): RecommendationResult =>
  RecommendationResult.parse({
    agentId: 'recommendation',
    recommendation: 'APPROVE',
    decisionRule: 'LOW_RISK',
    riskScore: 10,
    confidence: 0.95,
    hardStop: false,
    reasons: [],
    rationale: 'ok',
    rationaleSource: 'llm',
    inputs: [
      { agentId: 'document', status: 'PASS', confidence: 0.95 },
      { agentId: 'identity', status: 'PASS', confidence: 0.95 },
      { agentId: 'risk', status: 'PASS', confidence: 0.95 },
    ],
    durationMs: 1,
    ...over,
  });

const action = (r: RecommendationResult, mode: 'ALWAYS_HUMAN' | 'EXCEPTIONS_ONLY' = 'EXCEPTIONS_ONLY') =>
  routeRecommendation(r, mode).action;

describe('routeRecommendation', () => {
  it('ALWAYS_HUMAN refers everything', () => {
    expect(action(rec(), 'ALWAYS_HUMAN')).toBe('REFER_TO_HUMAN');
  });

  it('EXCEPTIONS_ONLY applies a clean approval and a request for information', () => {
    expect(action(rec())).toBe('APPLY');
    expect(action(rec({ recommendation: 'REQUEST_INFO', decisionRule: 'MISSING_INFO', riskScore: 45 }))).toBe('APPLY');
  });

  it.each([
    ['a rejection', { recommendation: 'REJECT', decisionRule: 'HARD_STOP', hardStop: true }],
    ['an escalation', { recommendation: 'ESCALATE', decisionRule: 'HIGH_SEVERITY' }],
    ['low confidence', { confidence: 0.8 }],
    ['risk at the approve limit', { riskScore: 30 }],
    ['an unknown risk score', { riskScore: null }],
  ] as const)('EXCEPTIONS_ONLY refers %s', (_label, over) => {
    expect(action(rec(over as Partial<RecommendationResult>))).toBe('REFER_TO_HUMAN');
  });

  it('refers when an agent failed, even if the AI recommended approval', () => {
    const r = rec({
      inputs: [
        { agentId: 'document', status: 'PASS', confidence: 0.95 },
        { agentId: 'identity', status: 'ERROR', confidence: 0.95 },
        { agentId: 'risk', status: 'PASS', confidence: 0.95 },
      ],
    });
    const decision = routeRecommendation(r, 'EXCEPTIONS_ONLY');
    expect(decision.action).toBe('REFER_TO_HUMAN');
    expect(decision.reasons).toEqual(['Agent(s) failed after all retries: identity']);
  });

  it('records every check, passed or not', () => {
    expect(routeRecommendation(rec(), 'EXCEPTIONS_ONLY').checks.map((c) => c.name)).toEqual([
      'mode_allows_auto_apply',
      'outcome_is_auto_applicable',
      'no_hard_stop',
      'all_agents_completed',
      'confidence_high_enough',
      'risk_within_auto_approve_limit',
    ]);
  });
});
