import type { CaseStatus } from '@app/shared';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { errorMessage } from '../api/client';
import { useCases } from '../api/hooks';
import { Badge } from '../components/Badge';
import { RecommendationBadge, StatusBadge } from '../components/StatusBadge';
import { MODE_LABEL, formatDateTime, humanize } from '../lib/format';

const TABS: { label: string; status?: CaseStatus }[] = [
  { label: 'All' },
  { label: 'Waiting for reviewer', status: 'AWAITING_HUMAN' },
  { label: 'Submitted', status: 'SUBMITTED' },
  { label: 'In review', status: 'IN_REVIEW' },
  { label: 'Needs info', status: 'NEEDS_INFO' },
  { label: 'Decided', status: 'DECIDED' },
];

export function CaseListPage() {
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') as CaseStatus | null) ?? undefined;
  const [search, setSearch] = useState(params.get('q') ?? '');
  const q = params.get('q') ?? undefined;
  const cases = useCases(status, q);
  const navigate = useNavigate();

  // Debounce the search box into the URL.
  useEffect(() => {
    const t = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (search.trim()) next.set('q', search.trim());
      else next.delete('q');
      if (next.toString() !== params.toString()) setParams(next, { replace: true });
    }, 250);
    return () => clearTimeout(t);
  }, [search, params, setParams]);

  const setStatus = (s?: CaseStatus) => {
    const next = new URLSearchParams(params);
    if (s) next.set('status', s);
    else next.delete('status');
    setParams(next);
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Cases</h1>
        <input
          className="search"
          type="search"
          placeholder="Search by name or id"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search cases"
        />
      </div>

      <nav className="tabs" aria-label="Filter by status">
        {TABS.map((t) => (
          <button
            key={t.label}
            className={`tab ${status === t.status ? 'tab-active' : ''}`}
            onClick={() => setStatus(t.status)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {cases.isPending && <p className="muted">Loading…</p>}
      {cases.isError && <p className="error">Could not load cases: {errorMessage(cases.error)}</p>}
      {cases.data && cases.data.items.length === 0 && <p className="muted empty">No cases match.</p>}
      {cases.data && cases.data.items.length > 0 && (
        <table className="table cases">
          <thead>
            <tr>
              <th>Applicant</th>
              <th>Country</th>
              <th>Industry</th>
              <th>Status</th>
              <th>AI recommendation</th>
              <th className="num">Risk</th>
              <th>Last run</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {cases.data.items.map((c) => (
              <tr key={c.id} className="clickable" onClick={() => navigate(`/cases/${c.id}`)}>
                <td>
                  <Link to={`/cases/${c.id}`} onClick={(e) => e.stopPropagation()}>
                    {c.applicantName}
                  </Link>
                  <div className="muted small mono">{c.id}</div>
                </td>
                <td>{c.country}</td>
                <td>{humanize(c.industry)}</td>
                <td>
                  <StatusBadge status={c.status} />
                  {c.finalOutcome && (
                    <div className="small muted">
                      {humanize(c.finalOutcome)} by {c.decidedBy?.replace('human:', '')}
                    </div>
                  )}
                </td>
                <td>
                  <RecommendationBadge value={c.latestRun?.recommendation} />
                </td>
                <td className="num">{c.latestRun?.riskScore ?? '—'}</td>
                <td>
                  {c.latestRun ? (
                    <>
                      <span className="small">{MODE_LABEL[c.latestRun.mode]}</span>
                      {c.latestRun.status === 'FAILED' && <Badge tone="bad">failed</Badge>}
                    </>
                  ) : (
                    <span className="muted small">Not reviewed</span>
                  )}
                </td>
                <td className="nowrap small">{formatDateTime(c.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {cases.data && <p className="muted small">{cases.data.total} case(s)</p>}
    </div>
  );
}
