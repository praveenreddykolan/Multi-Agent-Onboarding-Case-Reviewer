import type { ReviewRun } from '@app/shared';
import { AGENT_LABEL, MODE_LABEL, SEVERITY, humanize, pct } from '../lib/format';
import { Badge } from './Badge';
import { RecommendationBadge } from './StatusBadge';

function RiskMeter({ score }: { score: number | null }) {
  if (score === null) return <span className="muted">Unknown (risk agent did not complete)</span>;
  const tone = score >= 70 ? 'bad' : score >= 30 ? 'warn' : 'good';
  return (
    <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={score}>
      <div className={`meter-fill meter-${tone}`} style={{ width: `${score}%` }} />
      <span className="meter-label">{score} / 100</span>
    </div>
  );
}

export function RecommendationPanel({ run }: { run: ReviewRun }) {
  const rec = run.recommendation;
  if (!rec) {
    return (
      <section className="card">
        <h2>Recommendation</h2>
        <p className="muted">{run.status === 'RUNNING' ? 'Waiting for the agents…' : run.error ?? 'No recommendation.'}</p>
      </section>
    );
  }
  return (
    <section className="card">
      <h2>
        Recommendation <span className="tag">AI · recommends only</span>
      </h2>
      <div className="rec-head">
        <RecommendationBadge value={rec.recommendation} />
        <span className="muted small">rule {rec.decisionRule}</span>
      </div>

      <dl className="facts">
        <dt>Risk</dt>
        <dd>
          <RiskMeter score={rec.riskScore} />
        </dd>
        <dt>Confidence</dt>
        <dd>{pct(rec.confidence)}</dd>
        <dt>Mode</dt>
        <dd>{MODE_LABEL[run.mode]}</dd>
      </dl>

      {rec.reasons.length > 0 && (
        <>
          <h3>Why</h3>
          <ul className="reasons">
            {rec.reasons.map((r, i) => (
              <li key={i}>
                {r.severity && <Badge tone={SEVERITY[r.severity]}>{r.severity}</Badge>}{' '}
                <span className="muted small">{AGENT_LABEL[r.agentId]}</span>
                {r.code && <strong> {humanize(r.code)}</strong>}
                <div className="small">{r.message}</div>
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Rationale</h3>
      <p className="rationale">
        {rec.rationale}
        {rec.rationaleSource === 'fallback' && <span className="muted small"> (fallback text: the LLM call failed)</span>}
      </p>

      {run.routing && (
        <>
          <h3>
            Routing <span className="tag">Supervisor · rules</span>
          </h3>
          <p>
            {run.routing.action === 'APPLY' ? (
              <Badge tone="good">Applied by rule</Badge>
            ) : (
              <Badge tone="warn">Referred to a person</Badge>
            )}
          </p>
          <ul className="checks">
            {run.routing.checks.map((c) => (
              <li key={c.name} className={c.passed ? 'check-pass' : 'check-fail'}>
                <span aria-hidden>{c.passed ? '✓' : '✗'}</span> {c.detail}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
