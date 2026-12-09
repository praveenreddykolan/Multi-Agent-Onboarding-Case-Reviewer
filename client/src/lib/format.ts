import type { AgentStatus, CaseStatus, Recommendation, Severity } from '@app/shared';

export type Tone = 'neutral' | 'info' | 'good' | 'warn' | 'bad' | 'accent';

export const CASE_STATUS: Record<CaseStatus, { label: string; tone: Tone }> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  SUBMITTED: { label: 'Submitted', tone: 'info' },
  IN_REVIEW: { label: 'In review', tone: 'accent' },
  AWAITING_HUMAN: { label: 'Waiting for reviewer', tone: 'warn' },
  NEEDS_INFO: { label: 'Needs info', tone: 'warn' },
  DECIDED: { label: 'Decided', tone: 'good' },
};

export const RECOMMENDATION: Record<Recommendation, { label: string; tone: Tone }> = {
  APPROVE: { label: 'Approve', tone: 'good' },
  REJECT: { label: 'Reject', tone: 'bad' },
  REQUEST_INFO: { label: 'Request info', tone: 'warn' },
  ESCALATE: { label: 'Escalate', tone: 'bad' },
};

export const AGENT_STATUS: Record<AgentStatus, Tone> = { PASS: 'good', WARN: 'warn', FAIL: 'bad', ERROR: 'bad' };

export const SEVERITY: Record<Severity, Tone> = {
  info: 'neutral',
  low: 'info',
  medium: 'warn',
  high: 'bad',
  critical: 'bad',
};

export const AGENT_LABEL: Record<string, string> = {
  document: 'Document agent',
  identity: 'Identity agent',
  risk: 'Risk agent',
  recommendation: 'Recommendation agent',
  supervisor: 'Supervisor',
};

export const MODE_LABEL = { ALWAYS_HUMAN: 'Always human', EXCEPTIONS_ONLY: 'Exceptions only' } as const;

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export const formatDateTime = (iso: string) => dateTime.format(new Date(iso));
export const formatTime = (iso: string) => time.format(new Date(iso));
export const formatMoney = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 0 });
export const pct = (n: number) => `${Math.round(n * 100)}%`;
/** `DOC_MISSING` -> `Doc missing` */
export const humanize = (code: string) => code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, ' ');
