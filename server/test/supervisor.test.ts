import type { OnboardingCase, RunEvent } from '@app/shared';
import { describe, expect, it } from 'vitest';
import type { RecommendationAgent, SpecialistAgent } from '../src/agents/index.js';
import { SPECIALIST_AGENTS } from '../src/agents/index.js';
import { SqliteReviewStore, openDatabase } from '../src/db/index.js';
import { LLMError, type LLMCallOptions, type LLMProvider, type LLMRequest } from '../src/llm/index.js';
import { Supervisor, SupervisorError, type SupervisorDeps } from '../src/orchestration/index.js';
import { NOW, docs, fastLLM, makeCase, owner } from './fixtures.js';

/** Wraps an LLM and fails the calls whose seed matches. Seeds look like `case|run|agent|attempt`. */
class FlakyLLM implements LLMProvider {
  readonly model = 'flaky';
  readonly seeds: string[] = [];
  constructor(
    private readonly failWhen: (seed: string) => boolean,
    private readonly inner: LLMProvider = fastLLM(),
  ) {}
  async complete(req: LLMRequest, opts?: LLMCallOptions) {
    this.seeds.push(req.seed);
    if (this.failWhen(req.seed)) throw new LLMError('provider unavailable', 'PROVIDER_ERROR');
    return this.inner.complete(req, opts);
  }
}

function setup(caseOverrides: Partial<OnboardingCase> = {}, deps: Partial<SupervisorDeps> = {}) {
  const store = new SqliteReviewStore(openDatabase(':memory:'));
  store.insertCase(makeCase({ status: 'SUBMITTED', ...caseOverrides }));
  const waits: number[] = [];
  let n = 0;
  const supervisor = new Supervisor({
    store,
    llm: fastLLM(),
    clock: () => NOW,
    newRunId: () => `run_${++n}`,
    sleep: async (ms) => {
      waits.push(ms);
    },
    ...deps,
  });
  return { store, supervisor, waits };
}

const ofType = (trace: RunEvent[], type: RunEvent['type']) => trace.filter((e) => e.type === type);

describe('Supervisor: modes', () => {
  it('EXCEPTIONS_ONLY applies a clean approval by rule', async () => {
    const { store, supervisor } = setup();
    const run = await supervisor.review('case_1', { mode: 'EXCEPTIONS_ONLY' });
    expect(run.status).toBe('COMPLETED');
    expect(run.recommendation?.recommendation).toBe('APPROVE');
    expect(run.routing?.action).toBe('APPLY');
    expect(store.getCase('case_1')).toMatchObject({
      status: 'DECIDED',
      finalOutcome: 'APPROVED',
      decidedBy: 'supervisor',
    });
  });

  it('ALWAYS_HUMAN refers even a clean approval, keeping the recommendation', async () => {
    const { store, supervisor } = setup();
    const run = await supervisor.review('case_1', { mode: 'ALWAYS_HUMAN' });
    expect(run.recommendation?.recommendation).toBe('APPROVE');
    expect(run.routing).toMatchObject({ action: 'REFER_TO_HUMAN', mode: 'ALWAYS_HUMAN' });
    expect(store.getCase('case_1')).toMatchObject({ status: 'AWAITING_HUMAN', finalOutcome: null, decidedBy: null });
  });

  it('EXCEPTIONS_ONLY applies a request for information', async () => {
    const { store, supervisor } = setup({ documents: [docs.cert(), docs.id()] });
    const run = await supervisor.review('case_1', { mode: 'EXCEPTIONS_ONLY' });
    expect(run.recommendation?.recommendation).toBe('REQUEST_INFO');
    expect(run.routing?.action).toBe('APPLY');
    expect(store.getCase('case_1')?.status).toBe('NEEDS_INFO');
  });

  it('EXCEPTIONS_ONLY never rejects by rule: a sanctions hit goes to a person', async () => {
    const { store, supervisor } = setup({ beneficialOwners: [owner('Jane Doe', 60), owner('Viktor Kranz', 40)] });
    const run = await supervisor.review('case_1', { mode: 'EXCEPTIONS_ONLY' });
    expect(run.recommendation?.recommendation).toBe('REJECT');
    expect(run.routing?.action).toBe('REFER_TO_HUMAN');
    expect(run.routing?.reasons.join(' ')).toMatch(/needs a person/);
    expect(store.getCase('case_1')).toMatchObject({ status: 'AWAITING_HUMAN', finalOutcome: null });
  });

  it('EXCEPTIONS_ONLY refers an escalation', async () => {
    const { store, supervisor } = setup({ beneficialOwners: [owner('Jane Doe', 60), owner('Helena Marsh', 40)] });
    const run = await supervisor.review('case_1', { mode: 'EXCEPTIONS_ONLY' });
    expect(run.recommendation?.recommendation).toBe('ESCALATE');
    expect(store.getCase('case_1')?.status).toBe('AWAITING_HUMAN');
  });

  it('uses the request mode, then the case override, then the default (ALWAYS_HUMAN)', async () => {
    const withOverride = setup({ autonomyModeOverride: 'EXCEPTIONS_ONLY' });
    expect((await withOverride.supervisor.review('case_1')).mode).toBe('EXCEPTIONS_ONLY');

    const plain = setup();
    const run = await plain.supervisor.review('case_1');
    expect(run.mode).toBe('ALWAYS_HUMAN');
    expect(plain.store.getTrace(run.id)[0]?.payload).toMatchObject({ modeSource: 'default' });
  });
});

describe('Supervisor: parallel agents, retries and timeouts', () => {
  it('runs the three specialists at the same time', async () => {
    // Each summary call waits until all three have started. Run one after
    // another, the first would wait forever and time out.
    let arrived = 0;
    let release!: () => void;
    const allArrived = new Promise<void>((r) => (release = r));
    const inner = fastLLM();
    const barrier: LLMProvider = {
      model: 'barrier',
      async complete(req, opts) {
        if (req.task.kind === 'summarize_findings' && ++arrived === 3) release();
        if (req.task.kind === 'summarize_findings') await allArrived;
        return inner.complete(req, opts);
      },
    };
    const { supervisor } = setup({}, { llm: barrier, config: { agentTimeoutMs: 1_000 } });
    const run = await supervisor.review('case_1');
    expect(run.recommendation?.inputs.map((i) => i.status)).toEqual(['PASS', 'PASS', 'PASS']);
  });

  it('retries a failed agent and carries on when it recovers', async () => {
    const llm = new FlakyLLM((seed) => seed.endsWith('|identity|1'));
    const { store, supervisor, waits } = setup({}, { llm });
    const run = await supervisor.review('case_1', { mode: 'EXCEPTIONS_ONLY' });

    const trace = store.getTrace(run.id);
    expect(ofType(trace, 'agent.failed')).toHaveLength(1);
    expect(ofType(trace, 'agent.retrying')[0]?.payload).toMatchObject({ agentId: 'identity', nextAttempt: 2 });
    expect(waits).toEqual([250]);
    expect(store.getAgentResults(run.id).filter((r) => r.agentId === 'identity').map((r) => r.attempt)).toEqual([1, 2]);
    expect(run.routing?.action).toBe('APPLY');
  });

  it('gives up after 2 retries (3 attempts) and refers the case, even in EXCEPTIONS_ONLY', async () => {
    const llm = new FlakyLLM((seed) => seed.includes('|identity|'));
    const { store, supervisor, waits } = setup({}, { llm });
    const run = await supervisor.review('case_1', { mode: 'EXCEPTIONS_ONLY' });

    const trace = store.getTrace(run.id);
    expect(ofType(trace, 'agent.started').filter((e) => e.actor === 'identity')).toHaveLength(3);
    expect(ofType(trace, 'agent.gave_up')[0]?.payload).toMatchObject({ agentId: 'identity', attempts: 3 });
    expect(waits).toEqual([250, 500]);
    expect(run.recommendation).toMatchObject({ recommendation: 'ESCALATE', decisionRule: 'AGENT_ERROR' });
    expect(run.routing?.checks.find((c) => c.name === 'all_agents_completed')?.passed).toBe(false);
    expect(store.getCase('case_1')?.status).toBe('AWAITING_HUMAN');
  });

  it('honours a custom maxRetries', async () => {
    const llm = new FlakyLLM((seed) => seed.includes('|risk|'));
    const { store, supervisor } = setup({}, { llm, config: { maxRetries: 0 } });
    const run = await supervisor.review('case_1');
    expect(store.getAgentResults(run.id).filter((r) => r.agentId === 'risk')).toHaveLength(1);
  });

  it('aborts an attempt that takes too long, then retries it', async () => {
    const inner = fastLLM();
    // The document agent's first attempt hangs until aborted.
    const slow: LLMProvider = {
      model: 'slow',
      complete(req, opts) {
        if (!req.seed.endsWith('|document|1')) return inner.complete(req, opts);
        return new Promise((_, reject) =>
          opts?.signal?.addEventListener('abort', () => reject(new LLMError('aborted', 'ABORTED'))),
        );
      },
    };
    const { store, supervisor } = setup({}, { llm: slow, config: { agentTimeoutMs: 20 } });
    const run = await supervisor.review('case_1');
    const failed = ofType(store.getTrace(run.id), 'agent.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.payload.error).toContain('ABORTED');
    expect(run.recommendation?.inputs.every((i) => i.status !== 'ERROR')).toBe(true);
  });

  it('times out an agent that ignores the abort signal', async () => {
    const stuck: SpecialistAgent = { id: 'risk', run: () => new Promise(() => {}) };
    const specialists = [...SPECIALIST_AGENTS.filter((a) => a.id !== 'risk'), stuck];
    const { store, supervisor } = setup({}, { specialists, config: { agentTimeoutMs: 10, maxRetries: 1 } });
    const run = await supervisor.review('case_1');
    expect(ofType(store.getTrace(run.id), 'agent.failed').map((e) => e.payload.error)).toEqual([
      'Timed out after 10ms',
      'Timed out after 10ms',
    ]);
    expect(run.recommendation?.decisionRule).toBe('AGENT_ERROR');
  });
});

describe('Supervisor: trace', () => {
  it('saves every step, in order, and matches what listeners saw', async () => {
    const seen: RunEvent[] = [];
    const { store, supervisor } = setup();
    const run = await supervisor.review('case_1', { mode: 'EXCEPTIONS_ONLY', onEvent: (e) => seen.push(e) });
    const trace = store.getTrace(run.id);

    expect(trace).toEqual(seen);
    expect(trace.map((e) => e.seq)).toEqual(trace.map((_, i) => i + 1));
    expect(trace[0]?.type).toBe('run.started');
    expect(trace.at(-1)?.type).toBe('run.completed');
    expect(trace.map((e) => e.type)).toEqual(
      expect.arrayContaining(['supervisor.plan', 'recommendation.completed', 'routing.decided', 'case.updated']),
    );
    expect(store.getRun(run.id)).toEqual(run);
  });

  it('a failing listener does not break the run', async () => {
    const { supervisor } = setup();
    const errors = console.error;
    console.error = () => {};
    try {
      const run = await supervisor.review('case_1', {
        onEvent: () => {
          throw new Error('listener down');
        },
      });
      expect(run.status).toBe('COMPLETED');
    } finally {
      console.error = errors;
    }
  });
});

describe('Supervisor: AI recommends, never acts', () => {
  it('only the supervisor changes the case; agents only report', async () => {
    const { store, supervisor } = setup();
    const run = await supervisor.review('case_1', { mode: 'EXCEPTIONS_ONLY' });
    const trace = store.getTrace(run.id);
    for (const e of ofType(trace, 'case.updated')) expect(e.actor).toBe('supervisor');
    for (const e of trace.filter((x) => x.actor !== 'supervisor')) {
      expect(e.type).toMatch(/^(agent|recommendation)\./);
    }
  });

  it('the trace refuses a case change recorded by an AI agent', () => {
    const { store } = setup();
    store.createRun({
      id: 'run_x',
      caseId: 'case_1',
      mode: 'ALWAYS_HUMAN',
      status: 'RUNNING',
      recommendation: null,
      routing: null,
      caseStatusAfter: null,
      error: null,
      startedAt: NOW.toISOString(),
      finishedAt: null,
    });
    const event = (actor: RunEvent['actor']): RunEvent => ({
      runId: 'run_x',
      seq: 1,
      type: 'case.updated',
      actor,
      payload: {},
      createdAt: NOW.toISOString(),
    });
    expect(() => store.appendEvent(event('recommendation'))).toThrow(/cannot record/);
    expect(() => store.appendEvent(event('identity'))).toThrow(/cannot record/);
  });
});

describe('Supervisor: guards and failures', () => {
  it('refuses unknown cases', () => {
    const { supervisor } = setup();
    expect(() => supervisor.start('nope')).toThrow(SupervisorError);
  });

  it('refuses a case that is already decided', () => {
    const { supervisor } = setup({ status: 'DECIDED', finalOutcome: 'APPROVED', decidedBy: 'human:alex' });
    expect(() => supervisor.start('case_1')).toThrow(/CASE_NOT_REVIEWABLE|DECIDED/);
  });

  it('refuses a second review while one is running', async () => {
    const { supervisor } = setup();
    const first = supervisor.start('case_1');
    expect(() => supervisor.start('case_1')).toThrow(/IN_REVIEW/);
    await first.done;
  });

  it('can re-review a case that is waiting for a person', async () => {
    const { store, supervisor } = setup();
    await supervisor.review('case_1');
    expect(store.getCase('case_1')?.status).toBe('AWAITING_HUMAN');
    const second = await supervisor.review('case_1', { mode: 'EXCEPTIONS_ONLY' });
    expect(second.status).toBe('COMPLETED');
    expect(store.getCase('case_1')?.status).toBe('DECIDED');
  });

  it('marks the run FAILED and refers the case if the recommendation step breaks', async () => {
    const broken: RecommendationAgent = {
      id: 'recommendation',
      run: async () => {
        throw new Error('boom');
      },
    };
    const { store, supervisor } = setup({}, { recommender: broken });
    const run = await supervisor.review('case_1', { mode: 'EXCEPTIONS_ONLY' });
    expect(run).toMatchObject({ status: 'FAILED', caseStatusAfter: 'AWAITING_HUMAN' });
    expect(run.error).toContain('boom');
    expect(store.getTrace(run.id).at(-1)?.type).toBe('run.failed');
    expect(store.getCase('case_1')?.status).toBe('AWAITING_HUMAN');
  });
});
