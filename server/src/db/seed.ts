import type { CreateCaseParsed } from '@app/shared';
import { CreateCaseInput } from '@app/shared';
import { buildCase } from '../services/caseService.js';
import type { SqliteReviewStore } from './reviewStore.js';

const DAY_MS = 86_400_000;
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const daysFrom = (now: Date, days: number) => isoDate(new Date(now.getTime() + days * DAY_MS));

export interface SampleCase {
  id: string;
  /** What the reviewer should see. */
  expect: string;
  input: CreateCaseParsed;
}

/**
 * Five demo cases. Document dates are relative to `now`, so the clean case
 * stays clean whenever it is seeded.
 *
 * `case-agent-failure` is a normal-looking case: it fails only because
 * `.env.example` sets `MOCK_LLM_FORCE_FAIL=case-agent-failure:identity`.
 */
export function sampleCases(now: Date): SampleCase[] {
  const recent = daysFrom(now, -20);
  const idExpiry = daysFrom(now, 5 * 365);

  const make = (input: unknown) => CreateCaseInput.parse(input);

  const standardDocs = (name: string, reg: string, postalCode: string, holder: string) => [
    {
      type: 'certificate_of_incorporation',
      issueDate: '2018-03-14',
      extractedFields: { companyName: name, registrationNumber: reg },
    },
    { type: 'proof_of_address', issueDate: recent, extractedFields: { addressLine1: '1 Main St', postalCode } },
    {
      type: 'id_document',
      issueDate: '2023-01-10',
      expiryDate: idExpiry,
      extractedFields: { fullName: holder, documentNumber: 'P1234567' },
    },
  ];

  return [
    {
      id: 'case-clean',
      expect: 'APPROVE: every check passes',
      input: make({
        applicantName: 'Acme Widgets Ltd',
        registrationNumber: '08123456',
        country: 'GB',
        industry: 'SOFTWARE',
        incorporationDate: '2018-03-14',
        address: { line1: '1 Main St', city: 'London', postalCode: 'EC1A 1AA', country: 'GB' },
        expectedMonthlyVolume: 40_000,
        beneficialOwners: [
          { name: 'Jane Doe', dob: '1982-06-01', nationality: 'GB', ownershipPct: 70 },
          { name: 'Sam Patel', dob: '1979-11-23', nationality: 'GB', ownershipPct: 30 },
        ],
        documents: standardDocs('ACME Widgets Limited', '0812 3456', 'ec1a 1aa', 'Jane Doe'),
      }),
    },
    {
      id: 'case-missing-docs',
      expect: 'REQUEST_INFO: no proof of address, and no bank statement despite high volume',
      input: make({
        applicantName: 'Greenleaf Grocers Ltd',
        registrationNumber: '09876543',
        country: 'GB',
        industry: 'RETAIL',
        incorporationDate: '2016-07-01',
        address: { line1: '22 Market Rd', city: 'Leeds', postalCode: 'LS1 4AP', country: 'GB' },
        expectedMonthlyVolume: 150_000,
        beneficialOwners: [{ name: 'Tom Green', dob: '1975-02-11', nationality: 'GB', ownershipPct: 100 }],
        documents: standardDocs('Greenleaf Grocers Ltd', '09876543', 'LS1 4AP', 'Tom Green').filter(
          (d) => d.type !== 'proof_of_address',
        ),
      }),
    },
    {
      id: 'case-name-mismatch',
      expect: 'ESCALATE: the certificate names a different company',
      input: make({
        applicantName: 'Brightpath Logistics Ltd',
        registrationNumber: '07766554',
        country: 'GB',
        industry: 'PROFESSIONAL_SERVICES',
        incorporationDate: '2019-09-09',
        address: { line1: '5 Dock St', city: 'Bristol', postalCode: 'BS1 6QA', country: 'GB' },
        expectedMonthlyVolume: 60_000,
        beneficialOwners: [{ name: 'Maria Lopez', dob: '1985-04-30', nationality: 'ES', ownershipPct: 100 }],
        documents: standardDocs('Northwind Traders Ltd', '07766554', 'BS1 6QA', 'Maria Lopez'),
      }),
    },
    {
      id: 'case-high-risk',
      expect: 'ESCALATE: high-risk country and high-risk industry',
      input: make({
        applicantName: 'Pars Digital Exchange',
        registrationNumber: 'IR-556677',
        country: 'IR',
        industry: 'CRYPTO',
        incorporationDate: '2020-01-15',
        address: { line1: '9 Azadi Ave', city: 'Tehran', postalCode: '1458889', country: 'IR' },
        expectedMonthlyVolume: 90_000,
        beneficialOwners: [{ name: 'Reza Karimi', dob: '1980-08-08', nationality: 'IR', ownershipPct: 100 }],
        documents: standardDocs('Pars Digital Exchange', 'IR-556677', '1458889', 'Reza Karimi'),
      }),
    },
    {
      id: 'case-agent-failure',
      expect: 'ESCALATE (AGENT_ERROR): the identity agent fails all 3 attempts (MOCK_LLM_FORCE_FAIL)',
      input: make({
        applicantName: 'Northstar Analytics Ltd',
        registrationNumber: '11223344',
        country: 'GB',
        industry: 'SOFTWARE',
        incorporationDate: '2017-05-20',
        address: { line1: '3 Quay Rd', city: 'Manchester', postalCode: 'M3 4LZ', country: 'GB' },
        expectedMonthlyVolume: 30_000,
        beneficialOwners: [{ name: 'Priya Shah', dob: '1988-12-12', nationality: 'GB', ownershipPct: 100 }],
        documents: standardDocs('Northstar Analytics Ltd', '11223344', 'M3 4LZ', 'Priya Shah'),
      }),
    },
  ];
}

/** Inserts the sample cases that are not there yet. With `reset`, wipes everything first. */
export function seedSampleCases(
  store: SqliteReviewStore,
  now: Date,
  options: { reset?: boolean } = {},
): { inserted: string[]; skipped: string[] } {
  if (options.reset) store.clearAll();
  const inserted: string[] = [];
  const skipped: string[] = [];
  for (const s of sampleCases(now)) {
    if (store.getCase(s.id)) {
      skipped.push(s.id);
      continue;
    }
    store.insertCase(buildCase(s.id, s.input, now));
    inserted.push(s.id);
  }
  return { inserted, skipped };
}
