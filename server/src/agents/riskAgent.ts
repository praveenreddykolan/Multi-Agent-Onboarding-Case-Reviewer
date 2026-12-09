import type { FindingInput } from '@app/shared';
import { defineSpecialist } from './defineSpecialist.js';
import { clamp, monthsBetween, parseDate } from './util.js';

/** Points added to the base risk score. */
const SCORE = {
  base: 10,
  companyHighRiskCountry: 40,
  ownerHighRiskCountry: 20,
  industry: { medium: 10, high: 25, prohibited: 50 },
  companyTooNew: 15,
  volumeAboveLimit: 15,
} as const;

/**
 * Scores the case's inherent risk from country, industry, company age and
 * expected volume. Produces the risk score the recommendation agent uses.
 */
export const riskAgent = defineSpecialist('risk', (c, ref, now) => {
  const findings: FindingInput[] = [];
  let score = SCORE.base;
  let confidence = 0.95;

  if (ref.highRiskCountries.includes(c.country)) {
    score += SCORE.companyHighRiskCountry;
    findings.push({
      code: 'HIGH_RISK_COUNTRY',
      severity: 'high',
      message: `Company is registered in high-risk jurisdiction ${c.country}`,
      evidence: { subject: c.applicantName, country: c.country },
    });
  }
  for (const o of c.beneficialOwners) {
    if (ref.highRiskCountries.includes(o.nationality)) {
      score += SCORE.ownerHighRiskCountry;
      findings.push({
        code: 'HIGH_RISK_COUNTRY',
        severity: 'high',
        message: `Owner ${o.name} is a national of high-risk jurisdiction ${o.nationality}`,
        evidence: { subject: o.name, country: o.nationality },
      });
    }
  }

  const tier = ref.industryTiers[c.industry];
  if (tier) score += SCORE.industry[tier];
  if (tier === 'prohibited') {
    findings.push({
      code: 'PROHIBITED_INDUSTRY',
      severity: 'critical',
      hardStop: true,
      message: `Industry ${c.industry} is prohibited`,
      evidence: { industry: c.industry },
    });
  } else if (tier) {
    findings.push({
      code: 'HIGH_RISK_INDUSTRY',
      severity: tier === 'high' ? 'medium' : 'low',
      message: `Industry ${c.industry} is ${tier} risk`,
      evidence: { industry: c.industry, tier },
    });
  }

  const incorporated = parseDate(c.incorporationDate);
  if (incorporated > now) {
    confidence = 0.7;
    findings.push({
      code: 'INCORPORATION_DATE_INVALID',
      severity: 'medium',
      message: `Incorporation date ${c.incorporationDate} is in the future`,
      evidence: { incorporationDate: c.incorporationDate },
    });
  } else {
    const ageMonths = monthsBetween(incorporated, now);
    if (ageMonths < ref.minCompanyAgeMonths) {
      score += SCORE.companyTooNew;
      findings.push({
        code: 'COMPANY_TOO_NEW',
        severity: 'medium',
        message: `Company is ${ageMonths} months old (minimum ${ref.minCompanyAgeMonths})`,
        evidence: { ageMonths, minMonths: ref.minCompanyAgeMonths },
      });
    }
    if (ageMonths < ref.newCompanyMonths && c.expectedMonthlyVolume > ref.newCompanyVolumeLimit) {
      score += SCORE.volumeAboveLimit;
      findings.push({
        code: 'VOLUME_ABOVE_LIMIT',
        severity: 'medium',
        message: `Expected volume ${c.expectedMonthlyVolume} exceeds ${ref.newCompanyVolumeLimit} for a ${ageMonths}-month-old company`,
        evidence: { volume: c.expectedMonthlyVolume, limit: ref.newCompanyVolumeLimit, ageMonths },
      });
    }
  }

  return { findings, confidence, riskScore: clamp(score, 0, 100) };
});
