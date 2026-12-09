import { SEVERITY_RANK, type AgentStatus, type Finding } from '@app/shared';

const COMPANY_SUFFIXES = new Set([
  'ltd', 'limited', 'inc', 'incorporated', 'llc', 'plc', 'gmbh', 'co', 'corp',
  'corporation', 'company', 'sa', 'ag', 'bv', 'pvt', 'private',
]);

/** Lower-case, strip accents, punctuation and company suffixes. */
export function normalizeName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t && !COMPANY_SUFFIXES.has(t))
    .join(' ');
}

/** Upper-case letters and digits only, for comparing IDs and postal codes. */
export const normalizeCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Jaro-Winkler similarity, 0 (different) to 1 (identical). */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aMatched = new Array<boolean>(a.length).fill(false);
  const bMatched = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const lo = Math.max(0, i - range);
    const hi = Math.min(i + range + 1, b.length);
    for (let j = lo; j < hi; j++) {
      if (!bMatched[j] && a[i] === b[j]) {
        aMatched[i] = bMatched[j] = true;
        matches++;
        break;
      }
    }
  }
  if (!matches) return 0;
  let transpositions = 0;
  for (let i = 0, k = 0; i < a.length; i++) {
    if (!aMatched[i]) continue;
    while (!bMatched[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - transpositions / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < 4 && a[prefix] !== undefined && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

export const nameSimilarity = (a: string, b: string) => jaroWinkler(normalizeName(a), normalizeName(b));

export const round2 = (n: number) => Math.round(n * 100) / 100;

/** `YYYY-MM-DD` to a UTC Date. */
export const parseDate = (iso: string) => new Date(`${iso}T00:00:00Z`);

const DAY_MS = 86_400_000;

/** Whole days from `from` to `to` (negative if `to` is earlier). */
export const daysBetween = (from: Date, to: Date) => Math.floor((to.getTime() - from.getTime()) / DAY_MS);

/** Whole calendar months from `from` to `to`. */
export function monthsBetween(from: Date, to: Date): number {
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  if (to.getUTCDate() < from.getUTCDate()) months--;
  return months;
}

export const yearsBetween = (from: Date, to: Date) => Math.floor(monthsBetween(from, to) / 12);

/** FAIL on any hard stop or high/critical finding, WARN on low/medium, else PASS. */
export function statusFromFindings(findings: Finding[]): Exclude<AgentStatus, 'ERROR'> {
  if (findings.some((f) => f.hardStop || SEVERITY_RANK[f.severity] >= SEVERITY_RANK.high)) return 'FAIL';
  if (findings.some((f) => f.severity !== 'info')) return 'WARN';
  return 'PASS';
}

/** Most severe first; stable for equal severities. */
export const bySeverityDesc = (a: Finding, b: Finding) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];

export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
