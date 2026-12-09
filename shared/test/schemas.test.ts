import { describe, expect, it } from 'vitest';
import {
  AgentResult,
  CreateCaseInput,
  FINDING_CODES_BY_AGENT,
  FindingCode,
  OnboardingCase,
  RecommendationResult,
  UpdateCaseInput,
} from '../src/index.js';

const validCreate = {
  applicantName: 'Acme Widgets Ltd',
  registrationNumber: '12345678',
  country: 'GB',
  industry: 'SOFTWARE',
  incorporationDate: '2019-04-01',
  address: { line1: '1 High St', city: 'London', postalCode: 'EC1A 1AA', country: 'GB' },
  expectedMonthlyVolume: 50000,
  beneficialOwners: [{ name: 'Jane Doe', dob: '1980-02-03', nationality: 'GB', ownershipPct: 60 }],
  documents: [{ type: 'certificate_of_incorporation', issueDate: '2019-04-01' }],
};

describe('CreateCaseInput', () => {
  it('accepts a valid case and fills defaults', () => {
    const parsed = CreateCaseInput.parse(validCreate);
    expect(parsed.autonomyModeOverride).toBeNull();
    expect(parsed.documents[0]).toMatchObject({ expiryDate: null, extractedFields: {} });
  });

  it('allows ownership totals over 100% (an agent reports this, not validation)', () => {
    const owners = [
      { name: 'A', dob: '1980-01-01', nationality: 'GB', ownershipPct: 70 },
      { name: 'B', dob: '1980-01-01', nationality: 'GB', ownershipPct: 70 },
    ];
    expect(CreateCaseInput.safeParse({ ...validCreate, beneficialOwners: owners }).success).toBe(true);
  });

  it.each([
    ['lower-case country', { country: 'gb' }],
    ['bad date', { incorporationDate: '01/04/2019' }],
    ['unknown industry', { industry: 'PIRACY' }],
    ['negative volume', { expectedMonthlyVolume: -1 }],
    ['empty name', { applicantName: '' }],
  ])('rejects %s', (_label, patch) => {
    expect(CreateCaseInput.safeParse({ ...validCreate, ...patch }).success).toBe(false);
  });

  it('rejects ownership above 100 for a single owner', () => {
    const owners = [{ name: 'A', dob: '1980-01-01', nationality: 'GB', ownershipPct: 101 }];
    expect(CreateCaseInput.safeParse({ ...validCreate, beneficialOwners: owners }).success).toBe(false);
  });
});

describe('UpdateCaseInput', () => {
  it('accepts a partial update', () => {
    expect(UpdateCaseInput.safeParse({ expectedMonthlyVolume: 1000 }).success).toBe(true);
  });
});

describe('OnboardingCase', () => {
  const stored = {
    ...CreateCaseInput.parse(validCreate),
    id: 'case_1',
    status: 'SUBMITTED',
    finalOutcome: null,
    decidedBy: null,
    beneficialOwners: [],
    documents: [],
    createdAt: '2026-12-09T06:13:56.271Z',
    updatedAt: '2026-12-09T06:13:56.271Z',
  };

  it('accepts an undecided case', () => {
    expect(OnboardingCase.safeParse(stored).success).toBe(true);
  });

  it('accepts a decided case with outcome and decider', () => {
    const decided = { ...stored, status: 'DECIDED', finalOutcome: 'APPROVED', decidedBy: 'human:alex' };
    expect(OnboardingCase.safeParse(decided).success).toBe(true);
  });

  it('rejects DECIDED without an outcome', () => {
    expect(OnboardingCase.safeParse({ ...stored, status: 'DECIDED', decidedBy: 'supervisor' }).success).toBe(false);
  });

  it('rejects an outcome on an undecided case', () => {
    expect(OnboardingCase.safeParse({ ...stored, finalOutcome: 'APPROVED' }).success).toBe(false);
  });

  it('lets the supervisor approve but never reject', () => {
    const approved = { ...stored, status: 'DECIDED', finalOutcome: 'APPROVED', decidedBy: 'supervisor' };
    expect(OnboardingCase.safeParse(approved).success).toBe(true);
    expect(OnboardingCase.safeParse({ ...approved, finalOutcome: 'REJECTED' }).success).toBe(false);
  });

  it('rejects a malformed decidedBy', () => {
    const decided = { ...stored, status: 'DECIDED', finalOutcome: 'APPROVED', decidedBy: 'bob' };
    expect(OnboardingCase.safeParse(decided).success).toBe(false);
  });
});

describe('AgentResult', () => {
  const base = { agentId: 'document', status: 'WARN', confidence: 0.9, summary: 'ok', durationMs: 420 };

  it('accepts a valid result and fills defaults', () => {
    const r = AgentResult.parse({
      ...base,
      findings: [{ code: 'DOC_STALE', severity: 'low', message: 'Proof of address is 120 days old' }],
    });
    expect(r.attempt).toBe(1);
    expect(r.findings[0]).toMatchObject({ hardStop: false, evidence: {} });
  });

  it('rejects a finding code that belongs to another agent', () => {
    const r = AgentResult.safeParse({
      ...base,
      findings: [{ code: 'SANCTION_HIT', severity: 'critical', message: 'x' }],
    });
    expect(r.success).toBe(false);
  });

  it('requires an error message on ERROR and forbids it otherwise', () => {
    expect(AgentResult.safeParse({ ...base, status: 'ERROR', findings: [] }).success).toBe(false);
    expect(AgentResult.safeParse({ ...base, status: 'ERROR', findings: [], error: 'timeout' }).success).toBe(true);
    expect(AgentResult.safeParse({ ...base, findings: [], error: 'timeout' }).success).toBe(false);
  });

  it('rejects PASS with non-info findings', () => {
    const r = AgentResult.safeParse({
      ...base,
      status: 'PASS',
      findings: [{ code: 'DOC_STALE', severity: 'low', message: 'x' }],
    });
    expect(r.success).toBe(false);
  });

  it('only lets the risk agent set riskScore', () => {
    expect(AgentResult.safeParse({ ...base, findings: [], riskScore: 40 }).success).toBe(false);
    expect(
      AgentResult.safeParse({ ...base, agentId: 'risk', findings: [], riskScore: 40 }).success,
    ).toBe(true);
  });

  it.each([-0.1, 1.1])('rejects confidence %s', (confidence) => {
    expect(AgentResult.safeParse({ ...base, findings: [], confidence }).success).toBe(false);
  });
});

describe('FindingCode', () => {
  it('has no code shared by two agents', () => {
    const all = Object.values(FINDING_CODES_BY_AGENT).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(FindingCode.options).toHaveLength(all.length);
  });
});

describe('RecommendationResult', () => {
  const base = {
    agentId: 'recommendation',
    recommendation: 'APPROVE',
    decisionRule: 'LOW_RISK',
    riskScore: 10,
    confidence: 0.95,
    hardStop: false,
    reasons: [],
    rationale: 'Recommendation: approve.',
    rationaleSource: 'llm',
    inputs: [],
    durationMs: 3,
  };

  it('accepts a consistent result', () => {
    expect(RecommendationResult.safeParse(base).success).toBe(true);
  });

  it('rejects a recommendation that does not follow from its rule', () => {
    expect(RecommendationResult.safeParse({ ...base, decisionRule: 'HARD_STOP' }).success).toBe(false);
  });
});
