import type { AgentStatus, AutonomyMode, RunEvent, SpecialistAgentId } from '@app/shared';

export type StepState = 'pending' | 'running' | 'done' | 'failed';

export interface Attempt {
  attempt: number;
  state: 'running' | 'ok' | 'failed';
  status?: AgentStatus;
  error?: string;
  durationMs?: number;
}

export interface AgentLane {
  agentId: SpecialistAgentId;
  state: StepState;
  /** Waiting before the next attempt. */
  retrying: boolean;
  attempts: Attempt[];
  status?: AgentStatus;
  confidence?: number;
  riskScore?: number | null;
  summary?: string;
}

export interface Timeline {
  mode?: AutonomyMode;
  plan: StepState;
  lanes: AgentLane[];
  recommendation: StepState;
  routing: StepState;
  routingAction?: 'APPLY' | 'REFER_TO_HUMAN';
  outcome: StepState;
  outcomeTo?: string;
  outcomeReason?: string;
  run: 'running' | 'completed' | 'failed' | 'not_started';
  error?: string;
}

const SPECIALISTS: SpecialistAgentId[] = ['document', 'identity', 'risk'];

/** Folds a run's trace into the steps the timeline shows. Works on a partial trace too. */
export function buildTimeline(events: RunEvent[]): Timeline {
  const lanes = new Map<SpecialistAgentId, AgentLane>(
    SPECIALISTS.map((id) => [id, { agentId: id, state: 'pending', retrying: false, attempts: [] }]),
  );
  const t: Timeline = {
    plan: 'pending',
    lanes: [],
    recommendation: 'pending',
    routing: 'pending',
    outcome: 'pending',
    run: events.length ? 'running' : 'not_started',
  };

  for (const e of events) {
    const p = e.payload as Record<string, unknown>;
    const lane = lanes.get(e.actor as SpecialistAgentId) ?? lanes.get(p.agentId as SpecialistAgentId);
    switch (e.type) {
      case 'run.started':
        t.mode = p.mode as AutonomyMode;
        break;
      case 'supervisor.plan':
        t.plan = 'done';
        break;
      case 'agent.started':
        if (lane) {
          lane.state = 'running';
          lane.retrying = false;
          lane.attempts.push({ attempt: p.attempt as number, state: 'running' });
        }
        break;
      case 'agent.completed':
        if (lane) {
          const a = lane.attempts.at(-1);
          if (a) Object.assign(a, { state: 'ok', status: p.status, durationMs: p.durationMs });
          Object.assign(lane, {
            state: 'done',
            status: p.status,
            confidence: p.confidence,
            riskScore: p.riskScore,
            summary: p.summary,
          });
        }
        break;
      case 'agent.failed':
        if (lane) {
          const a = lane.attempts.at(-1);
          if (a) Object.assign(a, { state: 'failed', status: 'ERROR', error: p.error, durationMs: p.durationMs });
        }
        break;
      case 'agent.retrying':
        if (lane) lane.retrying = true;
        break;
      case 'agent.gave_up':
        if (lane) Object.assign(lane, { state: 'failed', status: 'ERROR', retrying: false });
        break;
      case 'recommendation.started':
        t.recommendation = 'running';
        break;
      case 'recommendation.completed':
        t.recommendation = 'done';
        t.routing = 'running';
        break;
      case 'routing.decided':
        t.routing = 'done';
        t.routingAction = p.action as Timeline['routingAction'];
        break;
      case 'case.updated':
        if (p.to !== 'IN_REVIEW') {
          t.outcome = 'done';
          t.outcomeTo = p.to as string;
          t.outcomeReason = p.reason as string;
        }
        break;
      case 'run.completed':
        t.run = 'completed';
        break;
      case 'run.failed':
        t.run = 'failed';
        t.error = p.error as string;
        if (t.recommendation === 'running') t.recommendation = 'failed';
        break;
    }
  }
  t.lanes = [...lanes.values()];
  return t;
}
