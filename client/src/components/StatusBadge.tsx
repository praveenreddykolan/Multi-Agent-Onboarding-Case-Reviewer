import type { CaseStatus, Recommendation } from '@app/shared';
import { CASE_STATUS, RECOMMENDATION } from '../lib/format';
import { Badge } from './Badge';

export function StatusBadge({ status }: { status: CaseStatus }) {
  const s = CASE_STATUS[status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

export function RecommendationBadge({ value }: { value: Recommendation | null | undefined }) {
  if (!value) return <span className="muted">—</span>;
  const r = RECOMMENDATION[value];
  return <Badge tone={r.tone}>{r.label}</Badge>;
}
