import { z } from 'zod';
import { CountryCode, Id, IsoDate, IsoDateTime } from './common.js';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const CaseStatus = z.enum([
  'DRAFT',
  'SUBMITTED',
  'IN_REVIEW',
  'AWAITING_HUMAN',
  'NEEDS_INFO',
  'DECIDED',
]);
export type CaseStatus = z.infer<typeof CaseStatus>;

export const FinalOutcome = z.enum(['APPROVED', 'REJECTED']);
export type FinalOutcome = z.infer<typeof FinalOutcome>;

/**
 * - ALWAYS_HUMAN: a person approves every case.
 * - EXCEPTIONS_ONLY: the supervisor's rules apply routine outcomes (approve,
 *   request info); every exception waits for a person.
 * In both modes the AI agents only recommend.
 */
export const AutonomyMode = z.enum(['ALWAYS_HUMAN', 'EXCEPTIONS_ONLY']);
export type AutonomyMode = z.infer<typeof AutonomyMode>;

export const Industry = z.enum([
  'SOFTWARE',
  'RETAIL',
  'MANUFACTURING',
  'PROFESSIONAL_SERVICES',
  'FINANCIAL_SERVICES',
  'CRYPTO',
  'GAMBLING',
  'ARMS',
  'OTHER',
]);
export type Industry = z.infer<typeof Industry>;

export const DocumentType = z.enum([
  'certificate_of_incorporation',
  'proof_of_address',
  'id_document',
  'bank_statement',
]);
export type DocumentType = z.infer<typeof DocumentType>;

export const DocumentStatus = z.enum(['RECEIVED', 'VERIFIED', 'REJECTED']);
export type DocumentStatus = z.infer<typeof DocumentStatus>;

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

export const Address = z.object({
  line1: z.string().min(1),
  line2: z.string().optional(),
  city: z.string().min(1),
  postalCode: z.string().min(1),
  country: CountryCode,
});
export type Address = z.infer<typeof Address>;

/**
 * Note: the total ownership across owners is NOT validated here on purpose.
 * The Data Consistency agent reports it as an `OWNERSHIP_INVALID` finding,
 * so bad data must be allowed into a case.
 */
export const BeneficialOwnerInput = z.object({
  name: z.string().min(1),
  dob: IsoDate,
  nationality: CountryCode,
  ownershipPct: z.number().min(0).max(100),
});
export type BeneficialOwnerInput = z.infer<typeof BeneficialOwnerInput>;

export const BeneficialOwner = BeneficialOwnerInput.extend({
  id: Id,
  caseId: Id,
});
export type BeneficialOwner = z.infer<typeof BeneficialOwner>;

/**
 * Metadata only in v1 (no file upload). `extractedFields` stands in for what
 * OCR would read from the document, e.g. `{ companyName, registrationNumber }`.
 * Expiry/staleness is checked by the Document agent, not here.
 */
export const OnboardingDocumentInput = z.object({
  type: DocumentType,
  issueDate: IsoDate,
  expiryDate: IsoDate.nullable().default(null),
  extractedFields: z.record(z.string(), z.unknown()).default({}),
});
export type OnboardingDocumentInput = z.input<typeof OnboardingDocumentInput>;

export const OnboardingDocument = z.object({
  id: Id,
  caseId: Id,
  type: DocumentType,
  issueDate: IsoDate,
  expiryDate: IsoDate.nullable(),
  extractedFields: z.record(z.string(), z.unknown()),
  status: DocumentStatus,
});
export type OnboardingDocument = z.infer<typeof OnboardingDocument>;

// ---------------------------------------------------------------------------
// Onboarding case
// ---------------------------------------------------------------------------

/** Applicant fields shared by create, update and the stored case. */
export const ApplicantProfile = z.object({
  applicantName: z.string().min(1).max(200),
  registrationNumber: z.string().min(1).max(50),
  country: CountryCode,
  industry: Industry,
  incorporationDate: IsoDate,
  address: Address,
  expectedMonthlyVolume: z.number().nonnegative(),
});
export type ApplicantProfile = z.infer<typeof ApplicantProfile>;

/** Body of `POST /api/cases`. */
export const CreateCaseInput = ApplicantProfile.extend({
  beneficialOwners: z.array(BeneficialOwnerInput).default([]),
  documents: z.array(OnboardingDocumentInput).default([]),
  autonomyModeOverride: AutonomyMode.nullable().default(null),
});
export type CreateCaseInput = z.input<typeof CreateCaseInput>;
export type CreateCaseParsed = z.output<typeof CreateCaseInput>;

/**
 * Body of `PATCH /api/cases/:id`. Every field is optional. When an array is
 * given it replaces the existing owners/documents in full.
 */
export const UpdateCaseInput = ApplicantProfile.partial().extend({
  // Declared without defaults: a missing field must mean "unchanged", never "reset to empty".
  beneficialOwners: z.array(BeneficialOwnerInput).optional(),
  documents: z.array(OnboardingDocumentInput).optional(),
  autonomyModeOverride: AutonomyMode.nullable().optional(),
});
export type UpdateCaseInput = z.input<typeof UpdateCaseInput>;

/** A case as stored and returned by the API. */
export const OnboardingCase = ApplicantProfile.extend({
  id: Id,
  status: CaseStatus,
  autonomyModeOverride: AutonomyMode.nullable(),
  finalOutcome: FinalOutcome.nullable(),
  /**
   * `supervisor` (rule-based auto-apply, approvals only) or `human:<name>`;
   * null until DECIDED. Never an AI agent.
   */
  decidedBy: z.string().regex(/^(supervisor|human:.+)$/).nullable(),
  beneficialOwners: z.array(BeneficialOwner),
  documents: z.array(OnboardingDocument),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).superRefine((c, ctx) => {
  const decided = c.status === 'DECIDED';
  if (decided !== (c.finalOutcome !== null)) {
    ctx.addIssue({
      code: 'custom',
      path: ['finalOutcome'],
      message: 'finalOutcome must be set if and only if status is DECIDED',
    });
  }
  if (c.decidedBy === 'supervisor' && c.finalOutcome === 'REJECTED') {
    ctx.addIssue({
      code: 'custom',
      path: ['decidedBy'],
      message: 'Only a human can reject a case',
    });
  }
  if (decided !== (c.decidedBy !== null)) {
    ctx.addIssue({
      code: 'custom',
      path: ['decidedBy'],
      message: 'decidedBy must be set if and only if status is DECIDED',
    });
  }
});
export type OnboardingCase = z.infer<typeof OnboardingCase>;
