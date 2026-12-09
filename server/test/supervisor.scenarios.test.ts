/**
 * Supervisor behaviour on the seeded sample cases:
 * 1. a clean case is approved,
 * 2. a failing agent leads to a referral to a person,
 * 3. ALWAYS_HUMAN mode never completes a case by itself.
 */
import type { SpecialistAgentId } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { SqliteReviewStore, openDatabase, sampleCases, seedSampleCases } from '../src/db/index.js';
import { MockLLM } from '../src/llm/index.js';
import { Supervisor } from '../src/orchestration/index.js';

const NOW = new Date('2026-12-01T09:00:00Z');
const SAMPLE_IDS = sampleCases(NOW).map((s) => s.id);

/** A fresh database with the 5 sample cases, and a supervisor that never really waits. */
function setup(forceFail: { caseId: string; agentId: SpecialistAgentId | null }[] = []) {
  const store = new SqliteReviewStore(openDatabase(':memory:'));
  seedSampleCases(store, NOW);
  const retryWaits: number[] = [];
  const supervisor = new Supervisor({
    store,
    llm: new MockLLM({ sleep: async () => {}, forceFail }),
    clock: () => NOW,
    sleep: async (ms) => {
      retryWaits.push(ms);
    },
  });
  return { store, supervisor, retryWaits };
}

describe('clean case is approved', () => {
  it('EXCEPTIONS_ONLY: the AI recommends APPROVE and the supervisor rule applies it', async () => {
    const { store, supervisor } = setup();
    const run = await supervisor.review('case-clean', { mode: 'EXCEPTIONS_ONLY' });

    expect(run.status).toBe('COMPLETED');
    expect(run.recommendation).toMatchObject({ recommendation: 'APPROVE', decisionRule: 'LOW_RISK', hardStop: false });
    expect(run.recommendation?.inputs.map((i) => i.status)).toEqual(['PASS', 'PASS', 'PASS']);
    expect(run.routing?.action).toBe('APPLY');
    expect(run.routing?.checks.every((c) => c.passed)).toBe(true);

    expect(store.getCase('case-clean')).toMatchObject({
      status: 'DECIDED',
      finalOutcome: 'APPROVED',
      decidedBy: 'supervisor',
    });
  });

  it('records the approval in the trace, made by the supervisor and not an AI agent', async () => {
    const { store, supervisor } = setup();
    const run = await supervisor.review('case-clean', { mode: 'EXCEPTIONS_ONLY' });
    const decided = store
      .getTrace(run.id)
      .filter((e) => e.type === 'case.updated' && (e.payload as { to: string }).to === 'DECIDED');

    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ actor: 'supervisor', payload: { finalOutcome: 'APPROVED' } });
  });

  it('each agent runs once: nothing failed, nothing retried', async () => {
    const { store, supervisor, retryWaits } = setup();
    const run = await supervisor.review('case-clean', { mode: 'EXCEPTIONS_ONLY' });
    expect(store.getAgentResults(run.id).map((r) => `${r.agentId}#${r.attempt}`).sort()).toEqual([
      'document#1',
      'identity#1',
      'risk#1',
    ]);
    expect(retryWaits).toEqual([]);
  });
});

describe('failing agent leads to a referral', () => {
  it('the sample agent-failure case: identity fails 3 times, case goes to a person', async () => {
    const { store, supervisor, retryWaits } = setup([{ caseId: 'case-agent-failure', agentId: 'identity' }]);
    const run = await supervisor.review('case-agent-failure', { mode: 'EXCEPTIONS_ONLY' });

    const identity = store.getAgentResults(run.id).filter((r) => r.agentId === 'identity');
    expect(identity.map((r) => [r.attempt, r.status])).toEqual([
      [1, 'ERROR'],
      [2, 'ERROR'],
      [3, 'ERROR'],
    ]);
    expect(retryWaits).toEqual([250, 500]);

    expect(run.status).toBe('COMPLETED');
    expect(run.recommendation).toMatchObject({ recommendation: 'ESCALATE', decisionRule: 'AGENT_ERROR', confidence: 0 });
    expect(run.routing?.action).toBe('REFER_TO_HUMAN');
    expect(run.routing?.reasons).toContain('Agent(s) failed after all retries: identity');

    expect(store.getCase('case-agent-failure')).toMatchObject({
      status: 'AWAITING_HUMAN',
      finalOutcome: null,
      decidedBy: null,
    });
    expect(store.getTrace(run.id).some((e) => e.type === 'agent.gave_up')).toBe(true);
  });

  it.each<SpecialistAgentId>(['document', 'identity', 'risk'])(
    'refers an otherwise clean case when the %s agent keeps failing',
    async (agentId) => {
      const { store, supervisor } = setup([{ caseId: 'case-clean', agentId }]);
      const run = await supervisor.review('case-clean', { mode: 'EXCEPTIONS_ONLY' });

      expect(run.recommendation?.decisionRule).toBe('AGENT_ERROR');
      expect(run.routing?.action).toBe('REFER_TO_HUMAN');
      expect(store.getCase('case-clean')?.status).toBe('AWAITING_HUMAN');
    },
  );

  it('still refers when every agent fails and the recommendation text falls back', async () => {
    const { store, supervisor } = setup([{ caseId: 'case-clean', agentId: null }]);
    const run = await supervisor.review('case-clean', { mode: 'EXCEPTIONS_ONLY' });

    expect(run.recommendation?.inputs.every((i) => i.status === 'ERROR')).toBe(true);
    expect(run.recommendation?.rationaleSource).toBe('fallback');
    expect(run.routing?.action).toBe('REFER_TO_HUMAN');
    expect(store.getCase('case-clean')?.status).toBe('AWAITING_HUMAN');
  });

  it('a failure that recovers on retry does not cause a referral', async () => {
    const { store, supervisor } = setup();
    const flaky = new Supervisor({
      store,
      // Fails only the first identity attempt.
      llm: {
        model: 'flaky',
        complete: (req, opts) =>
          req.seed.endsWith('|identity|1')
            ? Promise.reject(new Error('temporary outage'))
            : new MockLLM({ sleep: async () => {} }).complete(req, opts),
      },
      clock: () => NOW,
      sleep: async () => {},
    });
    const run = await flaky.review('case-clean', { mode: 'EXCEPTIONS_ONLY' });

    expect(run.routing?.action).toBe('APPLY');
    expect(store.getCase('case-clean')?.finalOutcome).toBe('APPROVED');
  });
});

describe('ALWAYS_HUMAN never completes a case by itself', () => {
  it.each(SAMPLE_IDS)('%s ends up waiting for a person, with no outcome set', async (caseId) => {
    const { store, supervisor } = setup([{ caseId: 'case-agent-failure', agentId: 'identity' }]);
    const run = await supervisor.review(caseId, { mode: 'ALWAYS_HUMAN' });

    expect(run.status).toBe('COMPLETED');
    expect(run.mode).toBe('ALWAYS_HUMAN');
    expect(run.routing?.action).toBe('REFER_TO_HUMAN');
    expect(run.caseStatusAfter).toBe('AWAITING_HUMAN');
    expect(store.getCase(caseId)).toMatchObject({ status: 'AWAITING_HUMAN', finalOutcome: null, decidedBy: null });

    // The case only ever moves into and out of review: never to DECIDED or NEEDS_INFO.
    const moves = store
      .getTrace(run.id)
      .filter((e) => e.type === 'case.updated')
      .map((e) => (e.payload as { to: string }).to);
    expect(moves).toEqual(['IN_REVIEW', 'AWAITING_HUMAN']);
  });

  it('even a clean APPROVE recommendation waits for a person', async () => {
    const { store, supervisor } = setup();
    const run = await supervisor.review('case-clean', { mode: 'ALWAYS_HUMAN' });

    expect(run.recommendation?.recommendation).toBe('APPROVE');
    expect(run.routing).toMatchObject({
      action: 'REFER_TO_HUMAN',
      reasons: ['Mode ALWAYS_HUMAN: a person approves every case'],
    });
    expect(store.getCase('case-clean')?.finalOutcome).toBeNull();
  });

  it('is the default when neither the request nor the case sets a mode', async () => {
    const { store, supervisor } = setup();
    const run = await supervisor.review('case-clean');

    expect(run.mode).toBe('ALWAYS_HUMAN');
    expect(store.getCase('case-clean')?.status).toBe('AWAITING_HUMAN');
  });

  it('re-reviewing a case still leaves it for a person', async () => {
    const { store, supervisor } = setup();
    await supervisor.review('case-clean', { mode: 'ALWAYS_HUMAN' });
    const second = await supervisor.review('case-clean', { mode: 'ALWAYS_HUMAN' });

    expect(second.routing?.action).toBe('REFER_TO_HUMAN');
    expect(store.getCase('case-clean')?.status).toBe('AWAITING_HUMAN');
    expect(store.listRuns('case-clean')).toHaveLength(2);
  });
});
