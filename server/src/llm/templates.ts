import type { AgentStatus, FindingCode, Recommendation, SpecialistAgentId } from '@app/shared';
import type { LLMTask } from './LLMProvider.js';
import type { Rng } from './random.js';

type Vars = Record<string, unknown>;

/** Replaces `{name}` with `vars.name`. Unknown names are left as-is so tests can spot them. */
export function fill(template: string, vars: Vars): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => {
    const value = vars[key];
    if (value === undefined || value === null) return whole;
    if (typeof value === 'number' && !Number.isInteger(value)) return value.toFixed(2);
    if (typeof value === 'number') return value.toLocaleString('en-US');
    return String(value);
  });
}

const OPENERS: Record<SpecialistAgentId, readonly string[]> = {
  document: [
    'I reviewed the onboarding documents submitted for {subject}.',
    'Document review for {subject} is complete.',
    'I checked each document on file for {subject} against the document policy.',
  ],
  identity: [
    'I screened {subject} and its beneficial owners against the watchlist and checked the ownership structure.',
    'Identity checks for {subject} and its owners are complete.',
  ],
  risk: [
    'I assessed the inherent risk profile of {subject}.',
    'Risk assessment for {subject} is complete.',
  ],
};

const NO_FINDINGS = [
  'I found no issues.',
  'Nothing needs attention.',
  'All checks came back clean.',
] as const;

/** Evidence keys each template uses must match what the agents put in `evidence`. */
const FINDING_LINES: Record<FindingCode, readonly string[]> = {
  DOC_MISSING: [
    'The required {documentType} has not been provided.',
    'No {documentType} is on file, although policy requires one.',
  ],
  DOC_EXPIRED: [
    'The {documentType} expired on {expiryDate}.',
    'The {documentType} is no longer valid: it expired on {expiryDate}.',
  ],
  DOC_STALE: [
    'The {documentType} is {ageDays} days old, beyond the {maxAgeDays}-day limit.',
    'At {ageDays} days old, the {documentType} is older than the {maxAgeDays} days policy allows.',
  ],
  DOC_FIELD_MISSING: [
    'The {documentType} is missing the field "{field}", so it could not be cross-checked.',
    'I could not read "{field}" from the {documentType}.',
  ],
  NAME_MISMATCH: [
    'The company name on the certificate ("{onDocument}") differs from the application ("{declared}"), similarity {similarity}.',
    'The application says "{declared}" but the certificate says "{onDocument}" (similarity {similarity}).',
  ],
  REGISTRATION_MISMATCH: [
    'The registration number on the certificate ({onDocument}) does not match the application ({declared}).',
    'Registration numbers disagree: application {declared}, certificate {onDocument}.',
  ],
  ADDRESS_MISMATCH: [
    'The proof of address shows postal code {documentPostalCode}, but the application gives {declaredPostalCode}.',
    'Postal codes do not match: {declaredPostalCode} declared, {documentPostalCode} on the proof of address.',
  ],
  SANCTION_HIT: [
    '{subject} matches the sanctions list entry "{listedName}" (similarity {similarity}).',
    'Sanctions screening matched {subject} to "{listedName}" with similarity {similarity}.',
  ],
  PEP_MATCH: [
    '{subject} matches the politically exposed person "{listedName}" (similarity {similarity}).',
    '{subject} appears to be a politically exposed person ("{listedName}", similarity {similarity}).',
  ],
  ID_NAME_MISMATCH: [
    'The ID document belongs to "{idName}", who is not a declared beneficial owner.',
    'I could not match the ID holder "{idName}" to any declared owner.',
  ],
  OWNERSHIP_INVALID: [
    'Declared ownership totals {totalPct}% across {ownerCount} owner(s), which is not valid.',
    'The ownership structure does not add up: {totalPct}% across {ownerCount} owner(s).',
  ],
  NO_CONTROLLING_OWNER: [
    'No owner holds at least {thresholdPct}%; the largest stake is {maxPct}%.',
    'The largest declared stake is {maxPct}%, below the {thresholdPct}% control threshold.',
  ],
  OWNER_DATA_INVALID: [
    'Beneficial owner {owner} has {problem}.',
    'The details for owner {owner} look wrong: {problem}.',
  ],
  HIGH_RISK_COUNTRY: [
    '{subject} is linked to high-risk jurisdiction {country}.',
    'There is exposure to {country}, a high-risk jurisdiction, through {subject}.',
  ],
  HIGH_RISK_INDUSTRY: [
    'The {industry} industry carries {tier} inherent risk.',
    'Operating in {industry} puts this applicant in the {tier}-risk industry tier.',
  ],
  PROHIBITED_INDUSTRY: [
    'The {industry} industry is prohibited by onboarding policy.',
    'Policy does not allow onboarding businesses in the {industry} industry.',
  ],
  COMPANY_TOO_NEW: [
    'The company is {ageMonths} months old, below the {minMonths}-month minimum.',
    'At {ageMonths} months since incorporation, the company is younger than the {minMonths} months required.',
  ],
  VOLUME_ABOVE_LIMIT: [
    'Expected monthly volume of {volume} exceeds the {limit} limit for a company only {ageMonths} months old.',
    'For a {ageMonths}-month-old company, the expected volume of {volume} per month is above the {limit} limit.',
  ],
  INCORPORATION_DATE_INVALID: [
    'The incorporation date {incorporationDate} is in the future, so company age could not be assessed.',
    'I could not assess company age: incorporation date {incorporationDate} has not happened yet.',
  ],
};

const CLOSERS: Record<Exclude<AgentStatus, 'ERROR'>, readonly string[]> = {
  PASS: ['Overall, this check passes.', 'My assessment: pass.'],
  WARN: [
    'Overall the case can proceed, but these points need attention.',
    'My assessment: pass with warnings.',
  ],
  FAIL: ['Overall, this check fails.', 'My assessment: fail. A reviewer should look at this.'],
};

const RECOMMENDATION_OPENERS: Record<Recommendation, readonly string[]> = {
  APPROVE: ['I recommend approving this case.', 'Recommendation: approve.'],
  REJECT: ['I recommend rejecting this case.', 'Recommendation: reject.'],
  REQUEST_INFO: [
    'I recommend asking the applicant for more information before deciding.',
    'Recommendation: request more information.',
  ],
  ESCALATE: [
    'I recommend escalating this case to a senior reviewer.',
    'Recommendation: escalate for manual review.',
  ],
};

const AGENT_LABEL: Record<SpecialistAgentId, string> = {
  document: 'document',
  identity: 'identity',
  risk: 'risk',
};

/** Capitalise and end with a full stop. */
const sentence = (s: string) => {
  const t = s.trim();
  return t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? '' : '.');
};

export function renderTask(task: LLMTask, rng: Rng): string {
  if (task.kind === 'summarize_findings') {
    const lines = [fill(rng.pick(OPENERS[task.agentId]), { subject: task.subject })];
    if (task.findings.length === 0) {
      lines.push(rng.pick(NO_FINDINGS));
    } else {
      for (const f of task.findings) {
        lines.push(fill(rng.pick(FINDING_LINES[f.code]), { ...f.evidence, message: f.message }));
      }
    }
    if (task.status !== 'ERROR') lines.push(rng.pick(CLOSERS[task.status]));
    return lines.join(' ');
  }

  const lines = [rng.pick(RECOMMENDATION_OPENERS[task.recommendation])];
  if (task.reasons.length > 0) {
    lines.push(rng.pick(['The main factors were:', 'This is based on the following:']));
    for (const r of task.reasons) lines.push(`(${AGENT_LABEL[r.agentId]}) ${sentence(r.message)}`);
  } else {
    lines.push(rng.pick(['All three agents reported clean results.', 'No agent raised a concern.']));
  }
  lines.push(
    task.riskScore === null
      ? 'No overall risk score is available because the risk agent did not complete.'
      : fill(rng.pick(['The overall risk score is {score}/100.', 'Overall risk: {score} out of 100.']), {
          score: task.riskScore,
        }),
  );
  return lines.join(' ');
}
