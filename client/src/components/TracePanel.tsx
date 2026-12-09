import type { RunEvent } from '@app/shared';
import { Fragment, useState } from 'react';
import { AGENT_LABEL, formatTime } from '../lib/format';

/** One-line description of an event; the full payload is behind "details". */
function describe(e: RunEvent): string {
  const p = e.payload as Record<string, unknown>;
  switch (e.type) {
    case 'run.started':
      return `Mode ${p.mode} (${String(p.modeSource).replace('_', ' ')})`;
    case 'supervisor.plan':
      return `Parallel: ${(p.parallel as string[]).join(', ')} · max retries ${p.maxRetries} · timeout ${p.agentTimeoutMs} ms`;
    case 'case.updated':
      return `${p.from} → ${p.to}${p.decidedBy ? ` (by ${p.decidedBy})` : ''}`;
    case 'agent.started':
      return `Attempt ${p.attempt} of ${p.maxAttempts}`;
    case 'agent.completed':
      return `${p.status} · confidence ${p.confidence}${p.riskScore != null ? ` · risk ${p.riskScore}` : ''} · ${p.durationMs} ms`;
    case 'agent.failed':
      return `Attempt ${p.attempt}: ${p.error}`;
    case 'agent.retrying':
      return `${p.agentId}: attempt ${p.nextAttempt} after ${p.backoffMs} ms`;
    case 'agent.gave_up':
      return `${p.agentId}: gave up after ${p.attempts} attempts`;
    case 'recommendation.completed':
      return `${p.recommendation} (${p.decisionRule}) · risk ${p.riskScore ?? 'n/a'}`;
    case 'routing.decided':
      return String(p.action);
    case 'run.completed':
      return `Case ${p.caseStatusAfter}`;
    case 'run.failed':
      return String(p.error);
    default:
      return '';
  }
}

export function TracePanel({ events }: { events: RunEvent[] }) {
  const [open, setOpen] = useState<number | null>(null);
  if (events.length === 0) return <p className="muted">No events yet.</p>;
  return (
    <table className="table trace">
      <thead>
        <tr>
          <th>#</th>
          <th>Time</th>
          <th>Actor</th>
          <th>Event</th>
          <th>Detail</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {events.map((e) => (
          <Fragment key={e.seq}>
            <tr className={e.type.includes('failed') || e.type.includes('gave_up') ? 'row-bad' : undefined}>
              <td className="num">{e.seq}</td>
              <td className="nowrap">{formatTime(e.createdAt)}</td>
              <td className="nowrap">
                <span className={`actor actor-${e.actor === 'supervisor' ? 'rules' : 'ai'}`}>
                  {AGENT_LABEL[e.actor] ?? e.actor}
                </span>
              </td>
              <td className="nowrap mono">{e.type}</td>
              <td>{describe(e)}</td>
              <td>
                <button className="btn-link" onClick={() => setOpen(open === e.seq ? null : e.seq)}>
                  {open === e.seq ? 'hide' : 'details'}
                </button>
              </td>
            </tr>
            {open === e.seq && (
              <tr>
                <td colSpan={6}>
                  <pre className="payload">{JSON.stringify(e.payload, null, 2)}</pre>
                </td>
              </tr>
            )}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
