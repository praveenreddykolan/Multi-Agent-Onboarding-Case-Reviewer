import type { FindingInput } from '@app/shared';
import { defineSpecialist } from './defineSpecialist.js';
import type { WatchlistEntry } from './referenceData.js';
import { clamp, nameSimilarity, parseDate, round2, yearsBetween } from './util.js';

/**
 * Screens the company and its owners against the watchlist, checks the
 * ownership structure and owner details, and matches the ID document to an
 * owner.
 */
export const identityAgent = defineSpecialist('identity', (c, ref, now) => {
  const findings: FindingInput[] = [];
  let nearMisses = 0;

  const subjects = [c.applicantName, ...c.beneficialOwners.map((o) => o.name)];
  for (const subject of subjects) {
    let best: { entry: WatchlistEntry; similarity: number } | null = null;
    for (const entry of ref.watchlist) {
      const similarity = nameSimilarity(subject, entry.name);
      if (!best || similarity > best.similarity) best = { entry, similarity };
    }
    if (!best) continue;
    const similarity = round2(best.similarity);
    const evidence = { subject, listedName: best.entry.name, similarity };
    if (best.similarity >= ref.nameMatchThreshold) {
      findings.push(
        best.entry.type === 'SANCTION'
          ? {
              code: 'SANCTION_HIT',
              severity: 'critical',
              hardStop: true,
              message: `${subject} matches sanctions entry "${best.entry.name}"`,
              evidence,
            }
          : {
              code: 'PEP_MATCH',
              severity: 'high',
              message: `${subject} matches politically exposed person "${best.entry.name}"`,
              evidence,
            },
      );
    } else if (best.similarity >= ref.nameNearThreshold) {
      nearMisses++;
    }
  }

  const owners = c.beneficialOwners;
  const totalPct = round2(owners.reduce((sum, o) => sum + o.ownershipPct, 0));
  if (owners.length === 0 || totalPct > 100) {
    findings.push({
      code: 'OWNERSHIP_INVALID',
      severity: 'high',
      message:
        owners.length === 0 ? 'No beneficial owners declared' : `Declared ownership totals ${totalPct}%`,
      evidence: { totalPct, ownerCount: owners.length },
    });
  } else {
    const maxPct = Math.max(...owners.map((o) => o.ownershipPct));
    if (maxPct < ref.controllingOwnerPct) {
      findings.push({
        code: 'NO_CONTROLLING_OWNER',
        severity: 'medium',
        message: `No owner holds ${ref.controllingOwnerPct}% or more (largest: ${maxPct}%)`,
        evidence: { maxPct, thresholdPct: ref.controllingOwnerPct },
      });
    }
  }

  for (const o of owners) {
    const dob = parseDate(o.dob);
    const problem =
      dob > now
        ? 'a date of birth in the future'
        : yearsBetween(dob, now) < ref.minOwnerAgeYears
          ? `an age under ${ref.minOwnerAgeYears} (${yearsBetween(dob, now)})`
          : null;
    if (problem) {
      findings.push({
        code: 'OWNER_DATA_INVALID',
        severity: 'medium',
        message: `Owner ${o.name} has ${problem}`,
        evidence: { owner: o.name, problem },
      });
    }
  }

  for (const doc of c.documents.filter((d) => d.type === 'id_document')) {
    const idName = doc.extractedFields.fullName;
    if (typeof idName !== 'string' || !idName.trim()) continue; // document agent reports the missing field
    const matchesOwner = owners.some((o) => nameSimilarity(o.name, idName) >= ref.nameNearThreshold);
    if (!matchesOwner) {
      findings.push({
        code: 'ID_NAME_MISMATCH',
        severity: 'medium',
        message: `ID document holder "${idName}" is not a declared owner`,
        evidence: { idName },
      });
    }
  }

  // A name close to, but under, the match threshold leaves real doubt. The
  // penalty must take confidence below the approve threshold (0.85), so a
  // near-miss is always looked at by a human.
  return { findings, confidence: clamp(0.95 - 0.15 * nearMisses, 0.5, 1) };
});
