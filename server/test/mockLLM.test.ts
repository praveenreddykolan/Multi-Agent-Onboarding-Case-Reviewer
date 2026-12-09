import { describe, expect, it } from 'vitest';
import { LLMError, MockLLM, createLLMProvider, type LLMRequest } from '../src/llm/index.js';

const request: LLMRequest = {
  seed: 'case_1|run_1|document|1',
  task: {
    kind: 'summarize_findings',
    agentId: 'document',
    status: 'WARN',
    subject: 'Acme Widgets Ltd',
    findings: [
      {
        code: 'DOC_STALE',
        severity: 'medium',
        message: 'old',
        evidence: { documentType: 'proof of address', ageDays: 120, maxAgeDays: 90 },
        hardStop: false,
      },
    ],
  },
};

/** A sleep stub that records each wait instead of waiting. */
function recordingSleep() {
  const waits: number[] = [];
  const sleep = async (ms: number, signal?: AbortSignal) => {
    if (signal?.aborted) throw new LLMError('aborted', 'ABORTED');
    waits.push(ms);
  };
  return { waits, sleep };
}

describe('MockLLM', () => {
  it('is deterministic for the same seed and task', async () => {
    const llm = new MockLLM({ sleep: async () => {} });
    const a = await llm.complete(request);
    const b = await llm.complete(request);
    expect(a).toEqual(b);
    expect(a.text).toContain('120 days');
    expect(a.model).toBe('mock-llm-v1');
    expect(a.completionTokens).toBeGreaterThan(0);
  });

  it('varies the wording across seeds', async () => {
    const llm = new MockLLM({ sleep: async () => {} });
    const texts = new Set<string>();
    for (let i = 0; i < 20; i++) texts.add((await llm.complete({ ...request, seed: `seed-${i}` })).text);
    expect(texts.size).toBeGreaterThan(1);
  });

  it('waits a seeded latency within the configured range', async () => {
    const { waits, sleep } = recordingSleep();
    const res = await new MockLLM({ minLatencyMs: 100, maxLatencyMs: 200, sleep }).complete(request);
    expect(res.latencyMs).toBeGreaterThanOrEqual(100);
    expect(res.latencyMs).toBeLessThanOrEqual(200);
    expect(waits).toEqual([res.latencyMs]);
  });

  it('streams chunks that join up to the full text', async () => {
    const { sleep } = recordingSleep();
    const chunks: string[] = [];
    const res = await new MockLLM({ sleep }).complete(request, { onToken: (c) => chunks.push(c) });
    expect(chunks.length).toBeGreaterThan(5);
    expect(chunks.join('')).toBe(res.text);
  });

  it('fails every call when errorRate is 1', async () => {
    const llm = new MockLLM({ errorRate: 1, sleep: async () => {} });
    await expect(llm.complete(request)).rejects.toMatchObject({ code: 'INJECTED_FAILURE' });
  });

  it('gives the same text whatever the errorRate, when the call succeeds', async () => {
    const a = await new MockLLM({ sleep: async () => {} }).complete(request);
    const b = await new MockLLM({ errorRate: 0.01, sleep: async () => {} }).complete(request);
    expect(b.text).toBe(a.text);
  });

  it('can be aborted with real timers', async () => {
    const llm = new MockLLM({ minLatencyMs: 5_000, maxLatencyMs: 5_000 });
    const controller = new AbortController();
    const pending = llm.complete(request, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('rejects invalid options', () => {
    expect(() => new MockLLM({ errorRate: 2 })).toThrow(RangeError);
    expect(() => new MockLLM({ minLatencyMs: 10, maxLatencyMs: 5 })).toThrow(RangeError);
  });
});

describe('forced failures', () => {
  it('fails only the matching case and agent', async () => {
    const llm = new MockLLM({ sleep: async () => {}, forceFail: [{ caseId: 'case_1', agentId: 'document' }] });
    await expect(llm.complete(request)).rejects.toMatchObject({ code: 'INJECTED_FAILURE' });
    await expect(llm.complete({ ...request, seed: 'case_2|run_1|document|1' })).resolves.toBeTruthy();
    const identity = { ...request, task: { ...request.task, agentId: 'identity' as const } };
    await expect(llm.complete(identity)).resolves.toBeTruthy();
  });

  it('fails every agent of the case when no agent is given', async () => {
    const llm = new MockLLM({ sleep: async () => {}, forceFail: [{ caseId: 'case_1', agentId: null }] });
    await expect(llm.complete(request)).rejects.toMatchObject({ code: 'INJECTED_FAILURE' });
  });
});

describe('createLLMProvider', () => {
  it('builds the mock from config', () => {
    const llm = createLLMProvider({ provider: 'mock', minLatencyMs: 0, maxLatencyMs: 0, errorRate: 0, forceFail: [] });
    expect(llm.model).toBe('mock-llm-v1');
  });
});
