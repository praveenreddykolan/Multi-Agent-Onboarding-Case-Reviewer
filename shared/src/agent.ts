import { z } from 'zod';
import { Id, IsoDateTime } from './common.js';

/** The three agents that inspect the case itself. */
export const SpecialistAgentId = z.enum(['document', 'identity', 'risk']);
export type SpecialistAgentId = z.infer<typeof SpecialistAgentId>;

/** Every agent, including the recommendation agent that only reads the others' output. */
export const AgentId = z.enum([...SpecialistAgentId.options, 'recommendation']);
export type AgentId = z.infer<typeof AgentId>;

export const AgentStatus = z.enum(['PASS', 'WARN', 'FAIL', 'ERROR']);
export type AgentStatus = z.infer<typeof AgentStatus>;

export const Severity = z.enum(['info', 'low', 'medium', 'high', 'critical']);
export type Severity = z.infer<typeof Severity>;

/** Severities in ascending order, for sorting and "at least X" comparisons. */
export const SEVERITY_RANK: Record<Severity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

/** Finding codes each specialist agent may emit. */
export const FINDING_CODES_BY_AGENT = {
  document: [
    'DOC_MISSING',
    'DOC_EXPIRED',
    'DOC_STALE',
    'DOC_FIELD_MISSING',
    'NAME_MISMATCH',
    'REGISTRATION_MISMATCH',
    'ADDRESS_MISMATCH',
  ],
  identity: [
    'SANCTION_HIT',
    'PEP_MATCH',
    'ID_NAME_MISMATCH',
    'OWNERSHIP_INVALID',
    'NO_CONTROLLING_OWNER',
    'OWNER_DATA_INVALID',
  ],
  risk: [
    'HIGH_RISK_COUNTRY',
    'HIGH_RISK_INDUSTRY',
    'PROHIBITED_INDUSTRY',
    'COMPANY_TOO_NEW',
    'VOLUME_ABOVE_LIMIT',
    'INCORPORATION_DATE_INVALID',
  ],
} as const satisfies Record<SpecialistAgentId, readonly string[]>;

export const FindingCode = z.enum([
  ...FINDING_CODES_BY_AGENT.document,
  ...FINDING_CODES_BY_AGENT.identity,
  ...FINDING_CODES_BY_AGENT.risk,
]);
export type FindingCode = z.infer<typeof FindingCode>;

/** What an agent produces for one issue it found. */
export const Finding = z.object({
  code: FindingCode,
  severity: Severity,
  message: z.string().min(1),
  /** Data that backs the finding, e.g. `{ documentType, ageDays, maxAgeDays }`. */
  evidence: z.record(z.string(), z.unknown()).default({}),
  /** Forces the case to a human, whatever the autonomy mode. */
  hardStop: z.boolean().default(false),
});
export type Finding = z.output<typeof Finding>;
export type FindingInput = z.input<typeof Finding>;

/** A finding as stored, with its override state. */
export const StoredFinding = Finding.extend({
  id: Id,
  agentResultId: Id,
  overridden: z.boolean(),
  overrideComment: z.string().nullable(),
});
export type StoredFinding = z.infer<typeof StoredFinding>;

/**
 * What a specialist agent's `run()` returns. Results are validated with this
 * schema, so a malformed result becomes an agent ERROR instead of bad data.
 */
export const AgentResult = z
  .object({
    agentId: SpecialistAgentId,
    status: AgentStatus,
    confidence: z.number().min(0).max(1),
    findings: z.array(Finding),
    /** Narrative from the LLM. */
    summary: z.string(),
    durationMs: z.number().int().nonnegative(),
    /** 1 for the first try, 2 after a retry. */
    attempt: z.number().int().min(1).default(1),
    /** Set only when status is ERROR. */
    error: z.string().optional(),
    /** Set only by the risk agent: inherent 0–100 risk score of the case. */
    riskScore: z.number().min(0).max(100).optional(),
  })
  .superRefine((r, ctx) => {
    const allowed: readonly string[] = FINDING_CODES_BY_AGENT[r.agentId];
    r.findings.forEach((f, i) => {
      if (!allowed.includes(f.code)) {
        ctx.addIssue({
          code: 'custom',
          path: ['findings', i, 'code'],
          message: `Agent "${r.agentId}" cannot emit finding code "${f.code}"`,
        });
      }
    });
    if (r.status === 'ERROR' && !r.error) {
      ctx.addIssue({ code: 'custom', path: ['error'], message: 'ERROR results need an error message' });
    }
    if (r.status !== 'ERROR' && r.error !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['error'], message: 'error is only allowed when status is ERROR' });
    }
    if (r.status === 'PASS' && r.findings.some((f) => f.severity !== 'info')) {
      ctx.addIssue({
        code: 'custom',
        path: ['status'],
        message: 'PASS results may only contain info-level findings',
      });
    }
    if (r.riskScore !== undefined && r.agentId !== 'risk') {
      ctx.addIssue({ code: 'custom', path: ['riskScore'], message: 'Only the risk agent sets riskScore' });
    }
  });
export type AgentResult = z.output<typeof AgentResult>;
export type AgentResultInput = z.input<typeof AgentResult>;

/** A specialist result as stored and returned by `GET /api/runs/:runId`. */
export const StoredAgentResult = z.object({
  id: Id,
  runId: Id,
  agentId: SpecialistAgentId,
  status: AgentStatus,
  confidence: z.number().min(0).max(1),
  summary: z.string(),
  durationMs: z.number().int().nonnegative(),
  attempt: z.number().int().min(1),
  error: z.string().nullable(),
  riskScore: z.number().min(0).max(100).nullable(),
  findings: z.array(StoredFinding),
  createdAt: IsoDateTime,
});
export type StoredAgentResult = z.infer<typeof StoredAgentResult>;
