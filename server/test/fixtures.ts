import type { BeneficialOwner, OnboardingCase, OnboardingDocument } from '@app/shared';
import {
  DEFAULT_REFERENCE_DATA,
  SPECIALIST_AGENTS,
  recommendationAgent,
  type SpecialistResults,
} from '../src/agents/index.js';
import { MockLLM } from '../src/llm/index.js';

export const NOW = new Date('2026-12-01T00:00:00Z');

/** Mock LLM with no real waiting. */
export const fastLLM = (errorRate = 0) => new MockLLM({ errorRate, sleep: async () => {} });

const owner = (name: string, ownershipPct: number, extra: Partial<BeneficialOwner> = {}): BeneficialOwner => ({
  id: `o_${name}`,
  caseId: 'case_1',
  name,
  dob: '1980-02-03',
  nationality: 'GB',
  ownershipPct,
  ...extra,
});

const doc = (
  type: OnboardingDocument['type'],
  issueDate: string,
  extractedFields: Record<string, unknown>,
  expiryDate: string | null = null,
): OnboardingDocument => ({
  id: `d_${type}`,
  caseId: 'case_1',
  type,
  issueDate,
  expiryDate,
  extractedFields,
  status: 'RECEIVED',
});

export const docs = {
  cert: (fields: Record<string, unknown> = {}) =>
    doc('certificate_of_incorporation', '2019-04-01', {
      companyName: 'ACME Widgets Limited',
      registrationNumber: '1234 5678',
      ...fields,
    }),
  poa: (issueDate = '2026-10-15', fields: Record<string, unknown> = {}) =>
    doc('proof_of_address', issueDate, { addressLine1: '1 High St', postalCode: 'ec1a1aa', ...fields }),
  id: (expiryDate = '2032-01-01', fields: Record<string, unknown> = {}) =>
    doc('id_document', '2022-01-01', { fullName: 'Jane Doe', documentNumber: 'X123', ...fields }, expiryDate),
  bank: () => doc('bank_statement', '2026-11-01', { accountHolder: 'Acme Widgets Ltd' }),
};

export { owner };

/** A case that should pass every check. Override any part of it. */
export function makeCase(overrides: Partial<OnboardingCase> = {}): OnboardingCase {
  return {
    id: 'case_1',
    applicantName: 'Acme Widgets Ltd',
    registrationNumber: '12345678',
    country: 'GB',
    industry: 'SOFTWARE',
    incorporationDate: '2019-04-01',
    address: { line1: '1 High St', city: 'London', postalCode: 'EC1A 1AA', country: 'GB' },
    expectedMonthlyVolume: 50_000,
    status: 'IN_REVIEW',
    autonomyModeOverride: null,
    finalOutcome: null,
    decidedBy: null,
    beneficialOwners: [owner('Jane Doe', 60), owner('John Smith', 40)],
    documents: [docs.cert(), docs.poa(), docs.id()],
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-11-30T10:00:00.000Z',
    ...overrides,
  };
}

/** Runs the three specialists in parallel, then the recommendation agent. */
export async function review(c: OnboardingCase, llm = fastLLM()) {
  const ctx = { case: c, reference: DEFAULT_REFERENCE_DATA, llm, now: NOW, seed: `${c.id}|run_1` };
  const list = await Promise.all(SPECIALIST_AGENTS.map((a) => a.run(ctx)));
  const results = Object.fromEntries(list.map((r) => [r.agentId, r])) as SpecialistResults;
  const recommendation = await recommendationAgent.run({ results, llm, seed: ctx.seed });
  return { results, recommendation, codes: list.flatMap((r) => r.findings.map((f) => f.code)) };
}
