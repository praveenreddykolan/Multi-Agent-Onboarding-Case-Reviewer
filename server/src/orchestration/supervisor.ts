import { randomUUID } from 'node:crypto';
import {
  AgentResult,
  type AutonomyMode,
  type CaseStatus,
  type OnboardingCase,
  type RecommendationResult,
  type ReviewRun,
  type RoutingDecision,
} from '@app/shared';
import {
  DEFAULT_RECOMMENDATION_POLICY,
  DEFAULT_REFERENCE_DATA,
  SPECIALIST_AGENTS,
  recommendationAgent,
  type RecommendationAgent,
  type RecommendationPolicy,
  type ReferenceData,
  type SpecialistAgent,
  type SpecialistContext,
  type SpecialistResults,
} from '../agents/index.js';
import type { ReviewStore } from '../db/index.js';
import type { LLMProvider } from '../llm/index.js';
import { DEFAULT_ROUTING_POLICY, routeRecommendation, type RoutingPolicy } from './routingPolicy.js';
import { TraceWriter, type RunEventListener } from './trace.js';

export interface SupervisorConfig {
  /** Retries after a failed attempt. 2 means up to 3 attempts per agent. */
  maxRetries: number;
  /** Per attempt. On timeout the attempt is aborted and counts as failed. */
  agentTimeoutMs: number;
  /** Wait before retry n is `retryBackoffMs * n`. */
  retryBackoffMs: number;
  /** Used when neither the request nor the case sets a mode. */
  defaultMode: AutonomyMode;
  routing: RoutingPolicy;
  recommendation: RecommendationPolicy;
}

export const DEFAULT_SUPERVISOR_CONFIG: SupervisorConfig = {
  maxRetries: 2,
  agentTimeoutMs: 10_000,
  retryBackoffMs: 250,
  defaultMode: 'ALWAYS_HUMAN',
  routing: DEFAULT_ROUTING_POLICY,
  recommendation: DEFAULT_RECOMMENDATION_POLICY,
};

export interface SupervisorDeps {
  store: ReviewStore;
  llm: LLMProvider;
  reference?: ReferenceData;
  specialists?: readonly SpecialistAgent[];
  recommender?: RecommendationAgent;
  config?: Partial<SupervisorConfig>;
  clock?: () => Date;
  newRunId?: () => string;
  sleep?: (ms: number) => Promise<void>;
}

export interface ReviewOptions {
  /** Overrides the case's and the default mode for this run. */
  mode?: AutonomyMode;
  /** Called with every trace event as it happens. */
  onEvent?: RunEventListener;
}

export type SupervisorErrorCode = 'CASE_NOT_FOUND' | 'CASE_NOT_REVIEWABLE';

export class SupervisorError extends Error {
  constructor(
    message: string,
    readonly code: SupervisorErrorCode,
  ) {
    super(message);
    this.name = 'SupervisorError';
  }
}

/** Statuses a review may start from. IN_REVIEW is excluded so a case is never reviewed twice at once. */
export const REVIEWABLE_STATUSES: ReadonlySet<CaseStatus> = new Set(['SUBMITTED', 'AWAITING_HUMAN']);

const errorText = (err: unknown) => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

/**
 * Runs a review. The supervisor is plain rule-based code, not AI:
 *
 * 1. Runs the document, identity and risk agents in parallel. A failed or
 *    timed-out attempt is retried up to `maxRetries` times.
 * 2. Passes their results to the recommendation agent.
 * 3. Routes the recommendation by mode: ALWAYS_HUMAN refers every case;
 *    EXCEPTIONS_ONLY applies routine outcomes by rule and refers the rest.
 * 4. Records every step in the trace.
 *
 * Only this class changes the case. The agents only report and recommend.
 */
export class Supervisor {
  private readonly config: SupervisorConfig;
  private readonly reference: ReferenceData;
  private readonly specialists: readonly SpecialistAgent[];
  private readonly recommender: RecommendationAgent;
  private readonly clock: () => Date;
  private readonly newRunId: () => string;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly deps: SupervisorDeps) {
    this.config = { ...DEFAULT_SUPERVISOR_CONFIG, ...deps.config };
    this.reference = deps.reference ?? DEFAULT_REFERENCE_DATA;
    this.specialists = deps.specialists ?? SPECIALIST_AGENTS;
    this.recommender = deps.recommender ?? recommendationAgent;
    this.clock = deps.clock ?? (() => new Date());
    this.newRunId = deps.newRunId ?? (() => `run_${randomUUID()}`);
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    if (this.config.maxRetries < 0 || !Number.isInteger(this.config.maxRetries)) {
      throw new RangeError('maxRetries must be a whole number >= 0');
    }
  }

  /** Runs a review and waits for it to finish. */
  review(caseId: string, options: ReviewOptions = {}): Promise<ReviewRun> {
    return this.start(caseId, options).done;
  }

  /**
   * Starts a review. Checks, run creation and the move to IN_REVIEW happen
   * before this returns, so a second start on the same case is refused.
   * `done` resolves with the finished run (FAILED if something broke) and
   * does not reject.
   */
  start(caseId: string, options: ReviewOptions = {}): { runId: string; done: Promise<ReviewRun> } {
    const { store } = this.deps;
    const c = store.getCase(caseId);
    if (!c) throw new SupervisorError(`Case ${caseId} not found`, 'CASE_NOT_FOUND');
    if (!REVIEWABLE_STATUSES.has(c.status)) {
      throw new SupervisorError(
        `Case ${caseId} is ${c.status}; a review can start only from ${[...REVIEWABLE_STATUSES].join(' or ')}`,
        'CASE_NOT_REVIEWABLE',
      );
    }

    const { mode, modeSource } = options.mode
      ? { mode: options.mode, modeSource: 'request' }
      : c.autonomyModeOverride
        ? { mode: c.autonomyModeOverride, modeSource: 'case_override' }
        : { mode: this.config.defaultMode, modeSource: 'default' };

    const runId = this.newRunId();
    const startedAt = this.clock();
    const run: ReviewRun = {
      id: runId,
      caseId,
      mode,
      status: 'RUNNING',
      recommendation: null,
      routing: null,
      caseStatusAfter: null,
      error: null,
      startedAt: startedAt.toISOString(),
      finishedAt: null,
    };
    store.createRun(run);
    const trace = new TraceWriter(store, runId, this.clock, options.onEvent);
    trace.emit('run.started', 'supervisor', { caseId, mode, modeSource });
    trace.emit('supervisor.plan', 'supervisor', {
      parallel: this.specialists.map((a) => a.id),
      then: 'recommendation',
      maxRetries: this.config.maxRetries,
      agentTimeoutMs: this.config.agentTimeoutMs,
    });
    const inReview = this.setCaseStatus(trace, c, 'IN_REVIEW', 'Review started');

    const done = this.execute(run, inReview, trace, startedAt);
    return { runId, done };
  }

  private async execute(run: ReviewRun, c: OnboardingCase, trace: TraceWriter, startedAt: Date): Promise<ReviewRun> {
    const { store } = this.deps;
    try {
      const seed = `${c.id}|${run.id}`;
      const ctx: Omit<SpecialistContext, 'attempt' | 'signal'> = {
        case: c,
        reference: this.reference,
        llm: this.deps.llm,
        now: startedAt,
        seed,
      };

      // 1. Specialists in parallel. runWithRetries never throws.
      const list = await Promise.all(this.specialists.map((agent) => this.runWithRetries(agent, ctx, run.id, trace)));
      const results = Object.fromEntries(list.map((r) => [r.agentId, r])) as SpecialistResults;

      // 2. Recommendation from their results only.
      trace.emit('recommendation.started', 'recommendation', {
        inputs: list.map((r) => ({ agentId: r.agentId, status: r.status })),
      });
      const recommendation = await this.recommender.run({
        results,
        llm: this.deps.llm,
        seed,
        policy: this.config.recommendation,
      });
      trace.emit('recommendation.completed', 'recommendation', {
        recommendation: recommendation.recommendation,
        decisionRule: recommendation.decisionRule,
        riskScore: recommendation.riskScore,
        confidence: recommendation.confidence,
        hardStop: recommendation.hardStop,
        reasons: recommendation.reasons,
        rationale: recommendation.rationale,
        rationaleSource: recommendation.rationaleSource,
      });

      // 3. Route by mode, and apply or refer.
      const routing = routeRecommendation(recommendation, run.mode, this.config.routing);
      trace.emit('routing.decided', 'supervisor', { ...routing });
      const after = this.applyRouting(trace, c, recommendation, routing);

      return this.finish(trace, {
        ...run,
        status: 'COMPLETED',
        recommendation,
        routing,
        caseStatusAfter: after.status,
      }, startedAt);
    } catch (err) {
      // Anything unexpected: hand the case to a person, record the failure.
      const error = errorText(err);
      let caseStatusAfter: CaseStatus | null = null;
      try {
        const current = store.getCase(c.id);
        if (current) {
          caseStatusAfter = this.setCaseStatus(trace, current, 'AWAITING_HUMAN', `Review failed: ${error}`).status;
        }
      } catch (inner) {
        console.error('Could not refer case after failed review:', inner);
      }
      return this.finish(trace, { ...run, status: 'FAILED', caseStatusAfter, error }, startedAt);
    }
  }

  private finish(trace: TraceWriter, run: ReviewRun, startedAt: Date): ReviewRun {
    const finishedAt = this.clock();
    const finished: ReviewRun = { ...run, finishedAt: finishedAt.toISOString() };
    this.deps.store.finishRun(finished);
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    if (finished.status === 'COMPLETED') {
      trace.emit('run.completed', 'supervisor', {
        caseStatusAfter: finished.caseStatusAfter,
        recommendation: finished.recommendation?.recommendation ?? null,
        routingAction: finished.routing?.action ?? null,
        durationMs,
      });
    } else {
      trace.emit('run.failed', 'supervisor', { error: finished.error, caseStatusAfter: finished.caseStatusAfter, durationMs });
    }
    return finished;
  }

  /** Runs one agent, retrying failed attempts. Returns the last result, which may be ERROR. */
  private async runWithRetries(
    agent: SpecialistAgent,
    ctx: Omit<SpecialistContext, 'attempt' | 'signal'>,
    runId: string,
    trace: TraceWriter,
  ): Promise<AgentResult> {
    const maxAttempts = this.config.maxRetries + 1;
    let last: AgentResult | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      trace.emit('agent.started', agent.id, { attempt, maxAttempts, timeoutMs: this.config.agentTimeoutMs });
      const result = await this.runOnce(agent, ctx, attempt);
      this.deps.store.saveAgentResult(runId, result, this.clock().toISOString());
      last = result;

      if (result.status !== 'ERROR') {
        trace.emit('agent.completed', agent.id, {
          attempt,
          status: result.status,
          confidence: result.confidence,
          riskScore: result.riskScore ?? null,
          findings: result.findings.map((f) => ({ code: f.code, severity: f.severity, hardStop: f.hardStop })),
          summary: result.summary,
          durationMs: result.durationMs,
        });
        return result;
      }

      trace.emit('agent.failed', agent.id, { attempt, error: result.error, durationMs: result.durationMs });
      if (attempt < maxAttempts) {
        const backoffMs = this.config.retryBackoffMs * attempt;
        trace.emit('agent.retrying', 'supervisor', { agentId: agent.id, nextAttempt: attempt + 1, backoffMs });
        await this.sleep(backoffMs);
      }
    }
    trace.emit('agent.gave_up', 'supervisor', {
      agentId: agent.id,
      attempts: maxAttempts,
      lastError: last?.error ?? null,
    });
    return last!;
  }

  /** One attempt with a timeout. Never throws: problems become an ERROR result. */
  private async runOnce(
    agent: SpecialistAgent,
    ctx: Omit<SpecialistContext, 'attempt' | 'signal'>,
    attempt: number,
  ): Promise<AgentResult> {
    const { agentTimeoutMs } = this.config;
    const errorResult = (error: string, durationMs: number): AgentResult =>
      AgentResult.parse({
        agentId: agent.id,
        status: 'ERROR',
        confidence: 0,
        findings: [],
        summary: '',
        durationMs,
        attempt,
        error,
      });

    const controller = new AbortController();
    const started = performance.now();
    let timer: NodeJS.Timeout | undefined;
    // If the agent ignores the abort, this result stands in for it.
    const timedOut = new Promise<AgentResult>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        // Give an agent that honours the abort one tick to return its own result first.
        setTimeout(() => resolve(errorResult(`Timed out after ${agentTimeoutMs}ms`, agentTimeoutMs)), 0);
      }, agentTimeoutMs);
    });

    try {
      const result = await Promise.race([
        agent.run({ ...ctx, attempt, signal: controller.signal }),
        timedOut,
      ]);
      if (result.agentId !== agent.id) {
        return errorResult(`Agent returned a result for "${result.agentId}"`, Math.round(performance.now() - started));
      }
      return result;
    } catch (err) {
      return errorResult(errorText(err), Math.round(performance.now() - started));
    } finally {
      clearTimeout(timer);
    }
  }

  /** Carries out the routing decision. Only the supervisor changes the case. */
  private applyRouting(
    trace: TraceWriter,
    c: OnboardingCase,
    rec: RecommendationResult,
    routing: RoutingDecision,
  ): OnboardingCase {
    if (routing.action === 'APPLY' && rec.recommendation === 'APPROVE') {
      return this.setCaseStatus(trace, c, 'DECIDED', 'Approved by rule (EXCEPTIONS_ONLY mode, all checks passed)', {
        finalOutcome: 'APPROVED',
        decidedBy: 'supervisor',
      });
    }
    if (routing.action === 'APPLY' && rec.recommendation === 'REQUEST_INFO') {
      return this.setCaseStatus(trace, c, 'NEEDS_INFO', 'More information requested by rule (EXCEPTIONS_ONLY mode)');
    }
    return this.setCaseStatus(trace, c, 'AWAITING_HUMAN', `Referred to a person: ${routing.reasons.join('; ')}`);
  }

  private setCaseStatus(
    trace: TraceWriter,
    c: OnboardingCase,
    status: CaseStatus,
    reason: string,
    outcome: { finalOutcome: 'APPROVED'; decidedBy: 'supervisor' } | null = null,
  ): OnboardingCase {
    const next = this.deps.store.updateCaseStatus(c.id, {
      status,
      finalOutcome: outcome?.finalOutcome ?? null,
      decidedBy: outcome?.decidedBy ?? null,
      updatedAt: this.clock().toISOString(),
    });
    trace.emit('case.updated', 'supervisor', {
      from: c.status,
      to: status,
      finalOutcome: next.finalOutcome,
      decidedBy: next.decidedBy,
      reason,
    });
    return next;
  }
}

