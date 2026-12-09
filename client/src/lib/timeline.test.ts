import type { RunEvent } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { buildTimeline } from './timeline';

let seq = 0;
const ev = (type: RunEvent['type'], actor: RunEvent['actor'], payload: Record<string, unknown> = {}): RunEvent => ({
  runId: 'run_1',
  seq: ++seq,
  type,
  actor,
  payload,
  createdAt: '2026-12-01T09:00:00.000Z',
});

describe('buildTimeline', () => {
  it('shows nothing started for an empty trace', () => {
    expect(buildTimeline([]).run).toBe('not_started');
  });

  it('tracks a run in progress, with a retry', () => {
    const t = buildTimeline([
      ev('run.started', 'supervisor', { mode: 'EXCEPTIONS_ONLY' }),
      ev('supervisor.plan', 'supervisor'),
      ev('agent.started', 'document', { attempt: 1 }),
      ev('agent.started', 'identity', { attempt: 1 }),
      ev('agent.failed', 'identity', { attempt: 1, error: 'LLMError[INJECTED_FAILURE]: boom' }),
      ev('agent.retrying', 'supervisor', { agentId: 'identity', nextAttempt: 2 }),
    ]);
    expect(t.mode).toBe('EXCEPTIONS_ONLY');
    expect(t.run).toBe('running');
    const identity = t.lanes.find((l) => l.agentId === 'identity')!;
    expect(identity).toMatchObject({ state: 'running', retrying: true });
    expect(identity.attempts).toEqual([
      { attempt: 1, state: 'failed', status: 'ERROR', error: 'LLMError[INJECTED_FAILURE]: boom', durationMs: undefined },
    ]);
    expect(t.lanes.find((l) => l.agentId === 'risk')?.state).toBe('pending');
  });

  it('marks an agent failed after it gives up, and follows the run to the end', () => {
    const t = buildTimeline([
      ev('run.started', 'supervisor', { mode: 'ALWAYS_HUMAN' }),
      ev('agent.started', 'risk', { attempt: 1 }),
      ev('agent.completed', 'risk', { attempt: 1, status: 'PASS', confidence: 0.95, riskScore: 10 }),
      ev('agent.gave_up', 'supervisor', { agentId: 'identity', attempts: 3 }),
      ev('recommendation.started', 'recommendation'),
      ev('recommendation.completed', 'recommendation'),
      ev('routing.decided', 'supervisor', { action: 'REFER_TO_HUMAN' }),
      ev('case.updated', 'supervisor', { from: 'IN_REVIEW', to: 'AWAITING_HUMAN', reason: 'Referred' }),
      ev('run.completed', 'supervisor'),
    ]);
    expect(t.lanes.find((l) => l.agentId === 'identity')?.state).toBe('failed');
    expect(t.lanes.find((l) => l.agentId === 'risk')).toMatchObject({ state: 'done', status: 'PASS', riskScore: 10 });
    expect(t).toMatchObject({
      recommendation: 'done',
      routing: 'done',
      routingAction: 'REFER_TO_HUMAN',
      outcome: 'done',
      outcomeTo: 'AWAITING_HUMAN',
      run: 'completed',
    });
  });

  it('ignores the move into review when finding the outcome', () => {
    const t = buildTimeline([ev('case.updated', 'supervisor', { from: 'SUBMITTED', to: 'IN_REVIEW' })]);
    expect(t.outcome).toBe('pending');
  });

  it('records a failed run', () => {
    const t = buildTimeline([
      ev('recommendation.started', 'recommendation'),
      ev('run.failed', 'supervisor', { error: 'boom' }),
    ]);
    expect(t).toMatchObject({ run: 'failed', error: 'boom', recommendation: 'failed' });
  });
});
