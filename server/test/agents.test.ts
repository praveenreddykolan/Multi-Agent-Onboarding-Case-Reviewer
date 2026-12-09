import { FindingCode, type DecisionRule, type FindingCode as Code, type Recommendation } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { docs, fastLLM, makeCase, owner, review } from './fixtures.js';

type Scenario = {
  name: string;
  overrides: Parameters<typeof makeCase>[0];
  expect: { recommendation: Recommendation; rule: DecisionRule; codes: Code[] };
};

const SCENARIOS: Scenario[] = [
  {
    name: 'clean case',
    overrides: {},
    expect: { recommendation: 'APPROVE', rule: 'LOW_RISK', codes: [] },
  },
  {
    name: 'medium-risk industry only',
    overrides: { industry: 'FINANCIAL_SERVICES' },
    expect: { recommendation: 'APPROVE', rule: 'LOW_RISK', codes: ['HIGH_RISK_INDUSTRY'] },
  },
  {
    name: 'expired ID document',
    overrides: { documents: [docs.cert(), docs.poa(), docs.id('2026-11-01')] },
    expect: { recommendation: 'REQUEST_INFO', rule: 'MISSING_INFO', codes: ['DOC_EXPIRED'] },
  },
  {
    name: 'stale proof of address',
    overrides: { documents: [docs.cert(), docs.poa('2026-06-01'), docs.id()] },
    expect: { recommendation: 'REQUEST_INFO', rule: 'MISSING_INFO', codes: ['DOC_STALE'] },
  },
  {
    name: 'missing proof of address',
    overrides: { documents: [docs.cert(), docs.id()] },
    expect: { recommendation: 'REQUEST_INFO', rule: 'MISSING_INFO', codes: ['DOC_MISSING'] },
  },
  {
    name: 'unreadable registration number',
    overrides: { documents: [docs.cert({ registrationNumber: '' }), docs.poa(), docs.id()] },
    expect: { recommendation: 'REQUEST_INFO', rule: 'MISSING_INFO', codes: ['DOC_FIELD_MISSING'] },
  },
  {
    name: 'sanctioned owner',
    overrides: { beneficialOwners: [owner('Jane Doe', 60), owner('Viktor Kranz', 40)] },
    expect: { recommendation: 'REJECT', rule: 'HARD_STOP', codes: ['SANCTION_HIT'] },
  },
  {
    // Similarity 0.89: under the 0.92 match threshold, so no finding, but the
    // near-miss lowers identity confidence enough to block auto-approval.
    name: 'owner name close to a sanctioned person',
    overrides: { beneficialOwners: [owner('Jane Doe', 60), owner('Victor Kranz', 40)] },
    expect: { recommendation: 'ESCALATE', rule: 'DEFAULT_ESCALATE', codes: [] },
  },
  {
    name: 'politically exposed owner',
    overrides: { beneficialOwners: [owner('Jane Doe', 60), owner('Helena Marsh', 40)] },
    expect: { recommendation: 'ESCALATE', rule: 'HIGH_SEVERITY', codes: ['PEP_MATCH'] },
  },
  {
    name: 'prohibited industry',
    overrides: { industry: 'ARMS' },
    expect: { recommendation: 'REJECT', rule: 'HARD_STOP', codes: ['PROHIBITED_INDUSTRY'] },
  },
  {
    name: 'high-risk country',
    overrides: { country: 'IR' },
    expect: { recommendation: 'ESCALATE', rule: 'HIGH_SEVERITY', codes: ['HIGH_RISK_COUNTRY'] },
  },
  {
    name: 'high-risk industry',
    overrides: { industry: 'CRYPTO' },
    expect: { recommendation: 'ESCALATE', rule: 'DEFAULT_ESCALATE', codes: ['HIGH_RISK_INDUSTRY'] },
  },
  {
    name: 'ownership over 100%',
    overrides: { beneficialOwners: [owner('Jane Doe', 70), owner('John Smith', 60)] },
    expect: { recommendation: 'ESCALATE', rule: 'HIGH_SEVERITY', codes: ['OWNERSHIP_INVALID'] },
  },
  {
    name: 'no controlling owner',
    overrides: {
      beneficialOwners: [
        owner('Jane Doe', 20),
        owner('John Smith', 20),
        owner('Amy Lee', 20),
        owner('Raj Patel', 20),
        owner('Tom Berg', 20),
      ],
    },
    expect: { recommendation: 'ESCALATE', rule: 'DEFAULT_ESCALATE', codes: ['NO_CONTROLLING_OWNER'] },
  },
  {
    name: 'under-age owner',
    overrides: { beneficialOwners: [owner('Jane Doe', 60), owner('John Smith', 40, { dob: '2015-01-01' })] },
    expect: { recommendation: 'ESCALATE', rule: 'DEFAULT_ESCALATE', codes: ['OWNER_DATA_INVALID'] },
  },
  {
    name: 'ID belongs to someone else',
    overrides: { documents: [docs.cert(), docs.poa(), docs.id(undefined, { fullName: 'Mark Ruiz' })] },
    expect: { recommendation: 'ESCALATE', rule: 'DEFAULT_ESCALATE', codes: ['ID_NAME_MISMATCH'] },
  },
  {
    name: 'company name differs',
    overrides: { documents: [docs.cert({ companyName: 'Northwind Traders' }), docs.poa(), docs.id()] },
    expect: { recommendation: 'ESCALATE', rule: 'HIGH_SEVERITY', codes: ['NAME_MISMATCH'] },
  },
  {
    name: 'registration number differs',
    overrides: { documents: [docs.cert({ registrationNumber: '87654321' }), docs.poa(), docs.id()] },
    expect: { recommendation: 'ESCALATE', rule: 'HIGH_SEVERITY', codes: ['REGISTRATION_MISMATCH'] },
  },
  {
    name: 'postal code differs',
    overrides: { documents: [docs.cert(), docs.poa(undefined, { postalCode: 'SW1A 2AA' }), docs.id()] },
    expect: { recommendation: 'ESCALATE', rule: 'DEFAULT_ESCALATE', codes: ['ADDRESS_MISMATCH'] },
  },
  {
    name: 'incorporation date in the future',
    overrides: { incorporationDate: '2027-01-01' },
    expect: { recommendation: 'ESCALATE', rule: 'DEFAULT_ESCALATE', codes: ['INCORPORATION_DATE_INVALID'] },
  },
  {
    name: 'new company with high volume and no bank statement',
    overrides: { incorporationDate: '2026-09-01', expectedMonthlyVolume: 300_000 },
    expect: {
      recommendation: 'REQUEST_INFO',
      rule: 'MISSING_INFO',
      codes: ['DOC_MISSING', 'COMPANY_TOO_NEW', 'VOLUME_ABOVE_LIMIT'],
    },
  },
];

describe('agents end to end', () => {
  it.each(SCENARIOS)('$name -> $expect.recommendation', async (s) => {
    const { recommendation, codes } = await review(makeCase(s.overrides));
    expect(codes.sort()).toEqual([...s.expect.codes].sort());
    expect(recommendation.recommendation).toBe(s.expect.recommendation);
    expect(recommendation.decisionRule).toBe(s.expect.rule);
  });

  it('covers every finding code across the scenarios', async () => {
    const seen = new Set<string>();
    for (const s of SCENARIOS) {
      (await review(makeCase(s.overrides))).codes.forEach((c) => seen.add(c));
    }
    expect([...seen].sort()).toEqual([...FindingCode.options].sort());
  });

  it('fills every template placeholder in summaries and rationales', async () => {
    for (const s of SCENARIOS) {
      const { results, recommendation } = await review(makeCase(s.overrides));
      for (const r of Object.values(results)) expect(r.summary, `${s.name}/${r.agentId}`).not.toMatch(/\{\w+\}/);
      expect(recommendation.rationale, s.name).not.toMatch(/\{\w+\}/);
    }
  });

  it('gives the same output for the same case', async () => {
    const strip = (x: Awaited<ReturnType<typeof review>>) =>
      JSON.stringify(x, (k, v) => (k === 'durationMs' ? 0 : v));
    expect(strip(await review(makeCase()))).toBe(strip(await review(makeCase())));
  });

  it('the risk agent sets a risk score and the others do not', async () => {
    const { results, recommendation } = await review(makeCase());
    expect(results.risk.riskScore).toBe(10);
    expect(results.document.riskScore).toBeUndefined();
    expect(results.identity.riskScore).toBeUndefined();
    expect(recommendation.riskScore).toBe(10);
  });

  it('turns an LLM failure into ERROR results, and still recommends with a fallback rationale', async () => {
    const { results, recommendation } = await review(makeCase(), fastLLM(1));
    for (const r of Object.values(results)) {
      expect(r.status).toBe('ERROR');
      expect(r.error).toContain('INJECTED');
    }
    expect(recommendation.recommendation).toBe('ESCALATE');
    expect(recommendation.decisionRule).toBe('AGENT_ERROR');
    expect(recommendation.rationaleSource).toBe('fallback');
    expect(recommendation.riskScore).toBeNull();
  });
});
