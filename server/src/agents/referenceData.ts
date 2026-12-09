import type { DocumentType, Industry } from '@app/shared';

export type IndustryTier = 'medium' | 'high' | 'prohibited';

export interface WatchlistEntry {
  name: string;
  type: 'SANCTION' | 'PEP';
}

/**
 * Lists and limits the agents check against. Static for now; later this can
 * be loaded from the `watchlist`, `policies` and `settings` tables.
 */
export interface ReferenceData {
  requiredDocuments: DocumentType[];
  /** Extra documents required above a monthly volume. */
  conditionalDocuments: { type: DocumentType; whenMonthlyVolumeAbove: number }[];
  requiredFields: Record<DocumentType, string[]>;
  maxDocumentAgeDays: Partial<Record<DocumentType, number>>;
  watchlist: WatchlistEntry[];
  highRiskCountries: string[];
  industryTiers: Partial<Record<Industry, IndustryTier>>;
  /** Name similarity (0–1) counted as a watchlist match. */
  nameMatchThreshold: number;
  /** Name similarity counted as "close": a minor mismatch or a near-miss. */
  nameNearThreshold: number;
  controllingOwnerPct: number;
  minOwnerAgeYears: number;
  minCompanyAgeMonths: number;
  /** Companies younger than this have a volume limit. */
  newCompanyMonths: number;
  newCompanyVolumeLimit: number;
}

export const DEFAULT_REFERENCE_DATA: ReferenceData = {
  requiredDocuments: ['certificate_of_incorporation', 'proof_of_address', 'id_document'],
  conditionalDocuments: [{ type: 'bank_statement', whenMonthlyVolumeAbove: 100_000 }],
  requiredFields: {
    certificate_of_incorporation: ['companyName', 'registrationNumber'],
    proof_of_address: ['addressLine1', 'postalCode'],
    id_document: ['fullName', 'documentNumber'],
    bank_statement: ['accountHolder'],
  },
  maxDocumentAgeDays: { proof_of_address: 90, bank_statement: 90 },
  // Fictional names, for demo purposes only.
  watchlist: [
    { name: 'Viktor Kranz', type: 'SANCTION' },
    { name: 'Black Harbor Shipping LLC', type: 'SANCTION' },
    { name: 'Helena Marsh', type: 'PEP' },
    { name: 'Rafael Ondine', type: 'PEP' },
  ],
  // FATF "call for action" jurisdictions.
  highRiskCountries: ['KP', 'IR', 'MM'],
  industryTiers: {
    FINANCIAL_SERVICES: 'medium',
    CRYPTO: 'high',
    GAMBLING: 'high',
    ARMS: 'prohibited',
  },
  nameMatchThreshold: 0.92,
  nameNearThreshold: 0.85,
  controllingOwnerPct: 25,
  minOwnerAgeYears: 18,
  minCompanyAgeMonths: 6,
  newCompanyMonths: 24,
  newCompanyVolumeLimit: 250_000,
};
