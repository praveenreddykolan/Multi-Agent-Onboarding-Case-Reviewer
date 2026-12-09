import { z } from 'zod';
import { SpecialistAgentId } from './agent.js';
import { AutonomyMode, CaseStatus } from './case.js';
import { Id, IsoDateTime } from './common.js';
import { RecommendationResult } from './recommendation.js';

// ---------------------------------------------------------------------------
// Routing: what the supervisor does with a recommendation
// ---------------------------------------------------------------------------

/**
 * - APPLY: the supervisor's rules carry out the recommendation (only possible
 *   in EXCEPTIONS_ONLY mode, and only for APPROVE or REQUEST_INFO).
 * - REFER_TO_HUMAN: the case waits for a person.
 */
export const RoutingAction = z.enum(['APPLY', 'REFER_TO_HUMAN']);
export type RoutingAction = z.infer<typeof RoutingAction>;

export const RoutingCheck = z.object({
  name: z.string().min(1),
  passed: z.boolean(),
  detail: z.string(),
});
export type RoutingCheck = z.infer<typeof RoutingCheck>;

export const RoutingDecision = z
  .object({
    action: RoutingAction,
    mode: AutonomyMode,
    /** Every guardrail checked, passed or not, for the audit trail. */
    checks: z.array(RoutingCheck),
    /** Why the case was referred; empty when applied. */
    reasons: z.array(z.string()),
  })
  .superRefine((d, ctx) => {
    if (d.action === 'APPLY' && d.mode === 'ALWAYS_HUMAN') {
      ctx.addIssue({ code: 'custom', path: ['action'], message: 'ALWAYS_HUMAN mode never applies automatically' });
    }
    if (d.action === 'APPLY' && d.checks.some((c) => !c.passed)) {
      ctx.addIssue({ code: 'custom', path: ['action'], message: 'Cannot apply when a check failed' });
    }
    if (d.action === 'REFER_TO_HUMAN' && d.reasons.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['reasons'], message: 'A referral needs at least one reason' });
    }
  });
export type RoutingDecision = z.infer<typeof RoutingDecision>;

// ---------------------------------------------------------------------------
// Trace: every step of a run, in order
// ---------------------------------------------------------------------------

export const RunEventType = z.enum([
  'run.started',
  'supervisor.plan',
  'case.updated',
  'agent.started',
  'agent.completed',
  'agent.failed',
  'agent.retrying',
  'agent.gave_up',
  'recommendation.started',
  'recommendation.completed',
  'routing.decided',
  'run.completed',
  'run.failed',
]);
export type RunEventType = z.infer<typeof RunEventType>;

/** Who did a step. `supervisor` is rule-based code, not AI. */
export const TraceActor = z.enum(['supervisor', ...SpecialistAgentId.options, 'recommendation']);
export type TraceActor = z.infer<typeof TraceActor>;

/**
 * Which kind of actor may record each event. AI agents may only report their
 * own work; only the supervisor can change a case or route it.
 */
export const EVENT_ACTOR_KIND: Record<RunEventType, 'supervisor' | 'specialist' | 'recommendation'> = {
  'run.started': 'supervisor',
  'supervisor.plan': 'supervisor',
  'case.updated': 'supervisor',
  'agent.started': 'specialist',
  'agent.completed': 'specialist',
  'agent.failed': 'specialist',
  'agent.retrying': 'supervisor',
  'agent.gave_up': 'supervisor',
  'recommendation.started': 'recommendation',
  'recommendation.completed': 'recommendation',
  'routing.decided': 'supervisor',
  'run.completed': 'supervisor',
  'run.failed': 'supervisor',
};

const actorKind = (actor: TraceActor) =>
  actor === 'supervisor' || actor === 'recommendation' ? actor : 'specialist';

export const RunEvent = z
  .object({
    runId: Id,
    /** 1, 2, 3, ... within the run. */
    seq: z.number().int().min(1),
    type: RunEventType,
    actor: TraceActor,
    payload: z.record(z.string(), z.unknown()),
    createdAt: IsoDateTime,
  })
  .superRefine((e, ctx) => {
    if (EVENT_ACTOR_KIND[e.type] !== actorKind(e.actor)) {
      ctx.addIssue({
        code: 'custom',
        path: ['actor'],
        message: `"${e.actor}" cannot record "${e.type}" events`,
      });
    }
  });
export type RunEvent = z.infer<typeof RunEvent>;

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

export const RunStatus = z.enum(['RUNNING', 'COMPLETED', 'FAILED']);
export type RunStatus = z.infer<typeof RunStatus>;

export const ReviewRun = z.object({
  id: Id,
  caseId: Id,
  mode: AutonomyMode,
  status: RunStatus,
  recommendation: RecommendationResult.nullable(),
  routing: RoutingDecision.nullable(),
  caseStatusAfter: CaseStatus.nullable(),
  error: z.string().nullable(),
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime.nullable(),
});
export type ReviewRun = z.infer<typeof ReviewRun>;
