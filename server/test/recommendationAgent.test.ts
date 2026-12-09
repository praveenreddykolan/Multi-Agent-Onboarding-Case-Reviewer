import type { AgentResult, AgentResultInput } from '@app/shared';
import { AgentResult as AgentResultSchema } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { recommendationAgent, type SpecialistResults } from '../src/agents/index.js';
import { fastLLM } from './fixtures.js';

const result = (agentId: AgentResult['agentId'], extra: Partial<AgentResultInput> = {}): AgentResult =>
  AgentResultSchema.parse({
    agentId,
    status: 'PASS',
    confidence: 0.95,
    findings: [],
    summary: 'ok',
    durationMs: 1,
    ...(agentId === 'risk' ? { riskScore: 10 } : {}),
    ...extra,
  });

const clean = (): SpecialistResults => ({
  document: result('document'),
  identity: result('identity'),
  risk: result('risk'),
});

const recommend = (results: SpecialistResults) =>
  recommendationAgent.run({ results, llm: fastLLM(), seed: 's' });

describe('recommendationAgent (works from agent outputs alone, no case)', () => {
  it('approves clean results', async () => {
    const r = await recommend(clean());
    expect(r).toMatchObject({ recommendation: 'APPROVE', decisionRule: 'LOW_RISK', confidence: 0.95, riskScore: 10 });
    expect(r.rationaleSource).toBe('llm');
    expect(r.inputs.map((i) => i.agentId)).toEqual(['document', 'identity', 'risk']);
  });

  it('escalates when any agent confidence is below the approve threshold', async () => {
    const results = { ...clean(), identity: result('identity', { confidence: 0.8 }) };
    const r = await recommend(results);
    expect(r.decisionRule).toBe('DEFAULT_ESCALATE');
    expect(r.reasons[0]?.message).toContain('confidence');
  });

  it('adds document and identity finding severities to the risk score', async () => {
    const results = {
      ...clean(),
      document: result('document', {
        status: 'WARN',
        findings: [{ code: 'DOC_STALE', severity: 'medium', message: 'old' }],
      }),
    };
    expect((await recommend(results)).riskScore).toBe(15);
  });

  it('escalates when the overall risk score reaches the threshold', async () => {
    const results = { ...clean(), risk: result('risk', { riskScore: 75 }) };
    const r = await recommend(results);
    expect(r).toMatchObject({ recommendation: 'ESCALATE', decisionRule: 'HIGH_RISK', riskScore: 75 });
  });

  it('prefers a hard stop over an agent error', async () => {
    const results = {
      ...clean(),
      identity: result('identity', {
        status: 'FAIL',
        findings: [{ code: 'SANCTION_HIT', severity: 'critical', message: 'hit', hardStop: true }],
      }),
      risk: result('risk', { status: 'ERROR', confidence: 0, riskScore: undefined, error: 'timeout' }),
    };
    const r = await recommend(results);
    expect(r).toMatchObject({ recommendation: 'REJECT', decisionRule: 'HARD_STOP', hardStop: true, riskScore: null });
  });

  it('respects a custom policy', async () => {
    const results = { ...clean(), risk: result('risk', { riskScore: 40 }) };
    const r = await recommendationAgent.run({
      results,
      llm: fastLLM(),
      seed: 's',
      policy: { approveMaxRisk: 50, escalateMinRisk: 90, approveMinConfidence: 0.9 },
    });
    expect(r.recommendation).toBe('APPROVE');
  });

  it('rejects results filed under the wrong agent', async () => {
    const results = { ...clean(), identity: result('document') };
    await expect(recommend(results)).rejects.toThrow('identity');
  });
});
