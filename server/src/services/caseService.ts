import { randomUUID } from 'node:crypto';
import {
  HumanDecisionBody,
  OnboardingCase,
  type CaseStatus,
  type CreateCaseParsed,
  type HumanAction,
  type UpdateCaseInput,
} from '@app/shared';
import { z } from 'zod';
import type { SqliteReviewStore } from '../db/index.js';
import { HttpError } from '../http/errors.js';

type DocumentInput = CreateCaseParsed['documents'][number];
type OwnerInput = CreateCaseParsed['beneficialOwners'][number];

const newId = (prefix: string) => `${prefix}_${randomUUID()}`;

const owners = (caseId: string, list: OwnerInput[]) =>
  list.map((o) => ({ ...o, id: newId('own'), caseId }));

const documents = (caseId: string, list: DocumentInput[]) =>
  list.map((d) => ({
    id: newId('doc'),
    caseId,
    type: d.type,
    issueDate: d.issueDate,
    expiryDate: d.expiryDate ?? null,
    extractedFields: d.extractedFields ?? {},
    status: 'RECEIVED' as const,
  }));

/** Builds a new, submitted case from validated input. */
export function buildCase(id: string, input: CreateCaseParsed, now: Date): OnboardingCase {
  const at = now.toISOString();
  const { beneficialOwners, documents: docs, autonomyModeOverride, ...profile } = input;
  return OnboardingCase.parse({
    ...profile,
    id,
    status: 'SUBMITTED',
    autonomyModeOverride,
    finalOutcome: null,
    decidedBy: null,
    beneficialOwners: owners(id, beneficialOwners),
    documents: documents(id, docs),
    createdAt: at,
    updatedAt: at,
  });
}

/** Statuses in which a case's details may be edited. */
const EDITABLE: ReadonlySet<CaseStatus> = new Set(['DRAFT', 'SUBMITTED', 'NEEDS_INFO', 'AWAITING_HUMAN']);

export class CaseService {
  constructor(
    private readonly store: SqliteReviewStore,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  get(id: string): OnboardingCase {
    const c = this.store.getCase(id);
    if (!c) throw new HttpError(404, 'CASE_NOT_FOUND', `Case ${id} not found`);
    return c;
  }

  create(input: CreateCaseParsed): OnboardingCase {
    const c = buildCase(newId('case'), input, this.clock());
    this.store.insertCase(c);
    return c;
  }

  /**
   * Edits a case. Any edit sends it back to SUBMITTED (a draft stays a draft),
   * because earlier recommendations no longer match the data.
   */
  update(id: string, input: UpdateCaseInput): OnboardingCase {
    const current = this.get(id);
    if (!EDITABLE.has(current.status)) {
      throw new HttpError(409, 'CASE_NOT_EDITABLE', `Case ${id} is ${current.status} and cannot be edited`);
    }
    const { beneficialOwners, documents: docs, ...rest } = input;
    const next = {
      ...current,
      ...rest,
      ...(beneficialOwners ? { beneficialOwners: owners(id, beneficialOwners) } : {}),
      ...(docs ? { documents: documents(id, docs as DocumentInput[]) } : {}),
      status: current.status === 'DRAFT' ? 'DRAFT' : 'SUBMITTED',
      updatedAt: this.clock().toISOString(),
    };
    return this.store.saveCase(next as OnboardingCase);
  }

  /** A person's decision on a case that is waiting for one. */
  decide(id: string, body: z.output<typeof HumanDecisionBody>): { case: OnboardingCase; action: HumanAction } {
    const current = this.get(id);
    if (current.status !== 'AWAITING_HUMAN') {
      throw new HttpError(
        409,
        'CASE_NOT_AWAITING_HUMAN',
        `Case ${id} is ${current.status}; only a case waiting for a person can be decided`,
      );
    }
    const at = this.clock().toISOString();
    const actor = `human:${body.reviewer}`;
    const change =
      body.action === 'REQUEST_INFO'
        ? { status: 'NEEDS_INFO' as const, finalOutcome: null, decidedBy: null }
        : {
            status: 'DECIDED' as const,
            finalOutcome: body.action === 'APPROVE' ? ('APPROVED' as const) : ('REJECTED' as const),
            decidedBy: actor,
          };
    const action: HumanAction = {
      id: newId('act'),
      caseId: id,
      runId: this.store.getLatestRun(id)?.id ?? null,
      actor,
      action: body.action,
      comment: body.comment,
      createdAt: at,
    };
    const updated = this.store.updateCaseStatus(id, { ...change, updatedAt: at });
    this.store.insertHumanAction(action);
    return { case: updated, action };
  }
}
