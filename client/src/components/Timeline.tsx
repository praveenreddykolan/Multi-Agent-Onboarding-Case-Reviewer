import type { AgentResult } from '@app/shared';
import type { ReactNode } from 'react';
import { AGENT_LABEL, AGENT_STATUS, CASE_STATUS, SEVERITY, humanize, pct } from '../lib/format';
import type { AgentLane, StepState, Timeline as T } from '../lib/timeline';
import { Badge } from './Badge';

function Step({ state, title, tag, children }: { state: StepState; title: string; tag: string; children?: ReactNode }) {
  return (
    <li className={`step step-${state}`}>
      <span className="step-dot" aria-hidden />
      <div className="step-body">
        <div className="step-head">
          <strong>{title}</strong>
          <span className="tag">{tag}</span>
          <span className="step-state">{STATE_LABEL[state]}</span>
        </div>
        {children}
      </div>
    </li>
  );
}

const STATE_LABEL: Record<StepState, string> = {
  pending: 'Waiting',
  running: 'Running…',
  done: 'Done',
  failed: 'Failed',
};

function LaneCard({ lane, result }: { lane: AgentLane; result?: AgentResult }) {
  return (
    <div className={`lane lane-${lane.state}`}>
      <div className="lane-head">
        <strong>{AGENT_LABEL[lane.agentId]}</strong>
        {lane.status && <Badge tone={AGENT_STATUS[lane.status]}>{lane.status}</Badge>}
      </div>
      <div className="lane-meta">
        {lane.confidence !== undefined && <span>Confidence {pct(lane.confidence)}</span>}
        {lane.riskScore != null && <span>Risk {lane.riskScore}</span>}
        {lane.state === 'running' && !lane.retrying && <span className="pulse">Working…</span>}
        {lane.retrying && <span className="warn-text">Retrying…</span>}
      </div>
      {lane.attempts.length > 0 && (
        <ol className="attempts">
          {lane.attempts.map((a) => (
            <li key={a.attempt} className={`attempt attempt-${a.state}`} title={a.error}>
              Attempt {a.attempt}: {a.state === 'running' ? 'running' : a.state === 'ok' ? 'ok' : 'failed'}
              {a.durationMs !== undefined && ` · ${a.durationMs} ms`}
              {a.error && <div className="attempt-error">{a.error}</div>}
            </li>
          ))}
        </ol>
      )}
      {result && result.findings.length > 0 && (
        <ul className="findings">
          {result.findings.map((f, i) => (
            <li key={i}>
              <Badge tone={SEVERITY[f.severity]}>{f.severity}</Badge> <strong>{humanize(f.code)}</strong>
              {f.hardStop && <Badge tone="bad">hard stop</Badge>}
              <div className="small">{f.message}</div>
            </li>
          ))}
        </ul>
      )}
      {result && result.findings.length === 0 && result.status !== 'ERROR' && <p className="small muted">No findings.</p>}
      {lane.summary && <p className="summary">“{lane.summary}”</p>}
    </div>
  );
}

/** The run as steps: plan, the three agents side by side, recommendation, routing, outcome. */
export function Timeline({ timeline, agentResults }: { timeline: T; agentResults: AgentResult[] }) {
  // The latest attempt per agent holds the findings shown.
  const latest = new Map<string, AgentResult>();
  for (const r of agentResults) {
    const prev = latest.get(r.agentId);
    if (!prev || r.attempt > prev.attempt) latest.set(r.agentId, r);
  }
  const specialistsState: StepState = timeline.lanes.every((l) => l.state === 'pending')
    ? 'pending'
    : timeline.lanes.some((l) => l.state === 'running' || l.state === 'pending')
      ? 'running'
      : timeline.lanes.some((l) => l.state === 'failed')
        ? 'failed'
        : 'done';

  return (
    <ol className="timeline">
      <Step state={timeline.plan} title="Plan" tag="Supervisor · rules">
        <p className="small muted">Run the three agents in parallel, retry failures up to 2 times, then recommend.</p>
      </Step>
      <Step state={specialistsState} title="Specialist agents (in parallel)" tag="AI · reports only">
        <div className="lanes">
          {timeline.lanes.map((lane) => (
            <LaneCard key={lane.agentId} lane={lane} result={latest.get(lane.agentId)} />
          ))}
        </div>
      </Step>
      <Step state={timeline.recommendation} title="Recommendation" tag="AI · recommends only" />
      <Step state={timeline.routing} title="Routing" tag="Supervisor · rules">
        {timeline.routingAction && (
          <p className="small">
            {timeline.routingAction === 'APPLY'
              ? 'Routine outcome: applied by rule.'
              : 'Referred to a person.'}
          </p>
        )}
      </Step>
      <Step state={timeline.run === 'failed' ? 'failed' : timeline.outcome} title="Outcome" tag="Supervisor · rules">
        {timeline.outcomeTo && (
          <p className="small">
            This review left the case <strong>{CASE_STATUS[timeline.outcomeTo as keyof typeof CASE_STATUS]?.label ?? timeline.outcomeTo}</strong>
            {timeline.outcomeReason && <> · {timeline.outcomeReason}</>}
          </p>
        )}
        {timeline.error && <p className="error small">{timeline.error}</p>}
      </Step>
    </ol>
  );
}
