import {
  LLMError,
  type LLMCallOptions,
  type LLMProvider,
  type LLMRequest,
  type LLMResponse,
} from './LLMProvider.js';
import { createRng } from './random.js';
import { renderTask } from './templates.js';

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface MockLLMOptions {
  /** Simulated latency range in ms. Default 300–1500. */
  minLatencyMs?: number;
  maxLatencyMs?: number;
  /** Share of calls that fail with INJECTED_FAILURE, 0–1. Default 0. */
  errorRate?: number;
  /**
   * Calls that always fail, for demos and tests. Matched on the case id, which
   * is the first part of every seed (`<caseId>|<runId>|...`), and optionally the agent.
   */
  forceFail?: { caseId: string; agentId: string | null }[];
  /** Replaceable for tests. */
  sleep?: SleepFn;
}

function abortError(): LLMError {
  return new LLMError('LLM call aborted', 'ABORTED');
}

export const realSleep: SleepFn = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const estimateTokens = (text: string) => Math.max(1, Math.ceil(text.length / 4));

/**
 * A deterministic stand-in for an LLM. It needs no network or API key: the
 * same seed and task always give the same text, latency and failure.
 */
export class MockLLM implements LLMProvider {
  readonly model = 'mock-llm-v1';
  private readonly minLatencyMs: number;
  private readonly maxLatencyMs: number;
  private readonly errorRate: number;
  private readonly sleep: SleepFn;
  private readonly forceFail: { caseId: string; agentId: string | null }[];

  constructor(options: MockLLMOptions = {}) {
    this.minLatencyMs = options.minLatencyMs ?? 300;
    this.maxLatencyMs = options.maxLatencyMs ?? 1500;
    this.errorRate = options.errorRate ?? 0;
    this.sleep = options.sleep ?? realSleep;
    this.forceFail = options.forceFail ?? [];
    if (this.minLatencyMs < 0 || this.maxLatencyMs < this.minLatencyMs) {
      throw new RangeError('Need 0 <= minLatencyMs <= maxLatencyMs');
    }
    if (this.errorRate < 0 || this.errorRate > 1) {
      throw new RangeError('errorRate must be between 0 and 1');
    }
  }

  private isForcedFailure(request: LLMRequest): boolean {
    if (this.forceFail.length === 0) return false;
    const caseId = request.seed.split('|')[0];
    const agentId = request.task.kind === 'summarize_findings' ? request.task.agentId : 'recommendation';
    return this.forceFail.some((r) => r.caseId === caseId && (r.agentId === null || r.agentId === agentId));
  }

  async complete(request: LLMRequest, options: LLMCallOptions = {}): Promise<LLMResponse> {
    const { signal, onToken } = options;
    if (signal?.aborted) throw abortError();

    // Always draw in the same order so the text does not depend on errorRate.
    const rng = createRng(`${request.seed}|${request.task.kind}`);
    const latencyMs = rng.int(this.minLatencyMs, this.maxLatencyMs);
    const fails = rng.next() < this.errorRate || this.isForcedFailure(request);
    const text = renderTask(request.task, rng);

    if (fails) {
      await this.sleep(Math.round(latencyMs / 2), signal);
      throw new LLMError('Mock LLM injected failure', 'INJECTED_FAILURE');
    }

    if (onToken) {
      const chunks = text.match(/\S+\s*/g) ?? [text];
      const perChunk = latencyMs / chunks.length;
      for (const chunk of chunks) {
        await this.sleep(perChunk, signal);
        onToken(chunk);
      }
    } else {
      await this.sleep(latencyMs, signal);
    }

    return {
      text,
      model: this.model,
      promptTokens: estimateTokens(JSON.stringify(request.task)),
      completionTokens: estimateTokens(text),
      latencyMs,
    };
  }
}
