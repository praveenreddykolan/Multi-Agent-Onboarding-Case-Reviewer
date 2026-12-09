import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../api/client';
import { keys, useCaseDetail, useRun, useTrace } from '../api/hooks';
import { CaseProfile } from '../components/CaseProfile';
import { DecisionPanel } from '../components/DecisionPanel';
import { RecommendationPanel } from '../components/RecommendationPanel';
import { RunControls } from '../components/RunControls';
import { StatusBadge } from '../components/StatusBadge';
import { Timeline } from '../components/Timeline';
import { TracePanel } from '../components/TracePanel';
import { MODE_LABEL, formatDateTime, humanize } from '../lib/format';
import { buildTimeline } from '../lib/timeline';

export function CaseDetailPage() {
  const { id = '' } = useParams();
  const detail = useCaseDetail(id);
  const [selectedRunId, setSelectedRunId] = useState<string | undefined>();
  const qc = useQueryClient();

  const runs = detail.data?.runs ?? [];
  const runId = selectedRunId ?? runs[0]?.id;
  const run = useRun(runId);
  const live = run.data?.run.status === 'RUNNING' || (!run.data && detail.data?.case.status === 'IN_REVIEW');
  const trace = useTrace(runId, live);
  const timeline = useMemo(() => buildTimeline(trace.data?.items ?? []), [trace.data]);

  // When the run finishes, fetch the final trace and the updated case once more.
  const runStatus = run.data?.run.status;
  useEffect(() => {
    if (runStatus && runStatus !== 'RUNNING' && runId) {
      void qc.invalidateQueries({ queryKey: keys.trace(runId) });
      void qc.invalidateQueries({ queryKey: keys.caseDetail(id) });
    }
  }, [runStatus, runId, id, qc]);

  if (detail.isPending) return <div className="page muted">Loading…</div>;
  if (detail.isError) {
    return (
      <div className="page">
        <Link to="/">← All cases</Link>
        <p className="error">{errorMessage(detail.error)}</p>
      </div>
    );
  }

  const { case: c, humanActions } = detail.data;

  return (
    <div className="page">
      <Link to="/" className="back">
        ← All cases
      </Link>
      <div className="page-head">
        <div>
          <h1>{c.applicantName}</h1>
          <span className="muted mono small">{c.id}</span>
        </div>
        <StatusBadge status={c.status} />
      </div>
      {c.finalOutcome && (
        <p className="outcome">
          Final outcome: <strong>{humanize(c.finalOutcome)}</strong> by{' '}
          {c.decidedBy === 'supervisor' ? 'rule (supervisor)' : c.decidedBy?.replace('human:', '')}
        </p>
      )}

      <RunControls
        c={c}
        onStarted={(newRunId) => {
          setSelectedRunId(newRunId);
          void qc.invalidateQueries({ queryKey: keys.caseDetail(id) });
        }}
      />

      <div className="layout">
        <div className="main-col">
          {runs.length > 0 && (
            <section className="card">
              <div className="card-head">
                <h2>Review</h2>
                {runs.length > 1 && (
                  <label className="small">
                    Run{' '}
                    <select value={runId} onChange={(e) => setSelectedRunId(e.target.value)}>
                      {runs.map((r, i) => (
                        <option key={r.id} value={r.id}>
                          {i === 0 ? 'Latest' : `#${runs.length - i}`} · {formatDateTime(r.startedAt)} · {MODE_LABEL[r.mode]} ·{' '}
                          {r.status}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              {trace.isError && <p className="error">{errorMessage(trace.error)}</p>}
              <Timeline timeline={timeline} agentResults={run.data?.agentResults ?? []} />
            </section>
          )}
          {runs.length === 0 && (
            <section className="card">
              <h2>Review</h2>
              <p className="muted">Not reviewed yet. Choose a mode and press “Run review”.</p>
            </section>
          )}

          {runs.length > 0 && (
            <section className="card">
              <h2>Trace</h2>
              <p className="small muted">Every step of the run, as saved. Green actors are rules; purple are AI agents.</p>
              <TracePanel events={trace.data?.items ?? []} />
            </section>
          )}

          <CaseProfile c={c} />
        </div>

        <aside className="side-col">
          {c.status === 'AWAITING_HUMAN' && <DecisionPanel c={c} />}
          {run.data && <RecommendationPanel run={run.data.run} />}
          {humanActions.length > 0 && (
            <section className="card">
              <h2>Decisions by people</h2>
              <ul className="history">
                {humanActions.map((a) => (
                  <li key={a.id}>
                    <strong>{humanize(a.action)}</strong> by {a.actor.replace('human:', '')}
                    <div className="small muted">{formatDateTime(a.createdAt)}</div>
                    {a.comment && <div className="small">“{a.comment}”</div>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
