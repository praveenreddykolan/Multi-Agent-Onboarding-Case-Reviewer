import type { DocumentType, FindingInput, OnboardingDocument } from '@app/shared';
import { defineSpecialist } from './defineSpecialist.js';
import { clamp, daysBetween, nameSimilarity, normalizeCode, parseDate, round2 } from './util.js';

const LABEL: Record<DocumentType, string> = {
  certificate_of_incorporation: 'certificate of incorporation',
  proof_of_address: 'proof of address',
  id_document: 'ID document',
  bank_statement: 'bank statement',
};

const isBlank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/**
 * Checks that required documents are present, valid, recent and complete, and
 * that they agree with what the applicant declared.
 */
export const documentAgent = defineSpecialist('document', (c, ref, now) => {
  const findings: FindingInput[] = [];

  // Latest document of each type.
  const latest = new Map<DocumentType, OnboardingDocument>();
  for (const d of c.documents) {
    const prev = latest.get(d.type);
    if (!prev || d.issueDate > prev.issueDate) latest.set(d.type, d);
  }

  const required = new Set<DocumentType>(ref.requiredDocuments);
  for (const cond of ref.conditionalDocuments) {
    if (c.expectedMonthlyVolume > cond.whenMonthlyVolumeAbove) required.add(cond.type);
  }
  for (const type of required) {
    if (!latest.has(type)) {
      findings.push({
        code: 'DOC_MISSING',
        severity: 'medium',
        message: `Required ${LABEL[type]} is missing`,
        evidence: { documentType: LABEL[type] },
      });
    }
  }

  let missingFields = 0;
  for (const [type, doc] of latest) {
    const documentType = LABEL[type];
    if (doc.expiryDate && parseDate(doc.expiryDate) < now) {
      findings.push({
        code: 'DOC_EXPIRED',
        severity: 'high',
        message: `${documentType} expired on ${doc.expiryDate}`,
        evidence: { documentType, expiryDate: doc.expiryDate },
      });
    } else {
      const maxAgeDays = ref.maxDocumentAgeDays[type];
      const ageDays = daysBetween(parseDate(doc.issueDate), now);
      if (maxAgeDays !== undefined && ageDays > maxAgeDays) {
        findings.push({
          code: 'DOC_STALE',
          severity: 'medium',
          message: `${documentType} is ${ageDays} days old (limit ${maxAgeDays})`,
          evidence: { documentType, ageDays, maxAgeDays },
        });
      }
    }
    for (const field of ref.requiredFields[type]) {
      if (isBlank(doc.extractedFields[field])) {
        missingFields++;
        findings.push({
          code: 'DOC_FIELD_MISSING',
          severity: 'low',
          message: `${documentType} is missing field "${field}"`,
          evidence: { documentType, field },
        });
      }
    }
  }

  const cert = latest.get('certificate_of_incorporation')?.extractedFields;
  if (cert && typeof cert.companyName === 'string' && cert.companyName.trim()) {
    const similarity = round2(nameSimilarity(c.applicantName, cert.companyName));
    if (similarity < 1) {
      findings.push({
        code: 'NAME_MISMATCH',
        severity: similarity >= ref.nameNearThreshold ? 'low' : 'high',
        message: `Company name on certificate ("${cert.companyName}") differs from application ("${c.applicantName}")`,
        evidence: { declared: c.applicantName, onDocument: cert.companyName, similarity },
      });
    }
  }
  if (cert && typeof cert.registrationNumber === 'string' && cert.registrationNumber.trim()) {
    if (normalizeCode(cert.registrationNumber) !== normalizeCode(c.registrationNumber)) {
      findings.push({
        code: 'REGISTRATION_MISMATCH',
        severity: 'high',
        message: `Registration number on certificate (${cert.registrationNumber}) does not match application (${c.registrationNumber})`,
        evidence: { declared: c.registrationNumber, onDocument: cert.registrationNumber },
      });
    }
  }

  const poa = latest.get('proof_of_address')?.extractedFields;
  if (poa && typeof poa.postalCode === 'string' && poa.postalCode.trim()) {
    if (normalizeCode(poa.postalCode) !== normalizeCode(c.address.postalCode)) {
      findings.push({
        code: 'ADDRESS_MISMATCH',
        severity: 'medium',
        message: `Postal code on proof of address (${poa.postalCode}) does not match application (${c.address.postalCode})`,
        evidence: { declaredPostalCode: c.address.postalCode, documentPostalCode: poa.postalCode },
      });
    }
  }

  // Each unreadable field means one fewer cross-check could run.
  return { findings, confidence: clamp(0.95 - 0.05 * missingFields, 0.6, 1) };
});
