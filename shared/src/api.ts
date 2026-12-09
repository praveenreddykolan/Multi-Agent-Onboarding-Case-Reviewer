import { z } from 'zod';
import {
  AutonomyMode,
  CaseStatus,
  CreateCaseInput,
  FinalOutcome,
  Industry,
  UpdateCaseInput,
} from './case.js';
import { CountryCode, Id, IsoDateTime } from './common.js';
import { Recommendation } from './recommendation.js';
import { RoutingAction, RunStatus } from './run.js';

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

const PathId = z.string().min(1).max(100).regex(/^[\w-]+$/, 'Invalid id');

export const CaseIdParams = z.object({ id: PathId });
export const RunIdParams = z.object({ runId: PathId });

/** `GET /api/cases` */
export const CaseListQuery = z.object({
  status: CaseStatus.optional(),
  /** Matches applicant name or case id. */
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type CaseListQuery = z.infer<typeof CaseListQuery>;

/** `POST /api/cases`. Unknown fields are refused so typos do not pass silently. */
export const CreateCaseBody = CreateCaseInput.strict();

/** `PATCH /api/cases/:id` */
export const UpdateCaseBody = UpdateCaseInput.strict().refine((b) => Object.keys(b).length > 0, {
  message: 'Nothing to update',
});

/** `POST /api/cases/:id/reviews` */
export const StartReviewBody = z
  .object({
    /** Overrides the case's and the default mode for this review. */
    mode: AutonomyMode.optional(),
  })
  .strict();
export type StartReviewBody = z.infer<typeof StartReviewBody>;

export const StartReviewQuery = z.object({
  /** `true` waits for the review to finish and returns the run. */
  wait: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export const HumanDecisionAction = z.enum(['APPROVE', 'REJECT', 'REQUEST_INFO']);
export type HumanDecisionAction = z.infer<typeof HumanDecisionAction>;

/** `POST /api/cases/:id/decision`: a person's decision on a case waiting for them. */
export const HumanDecisionBody = z
  .object({
    action: HumanDecisionAction,
    /** Who decided. No login yet, so it is given here. */
    reviewer: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[\w.@' -]+$/, 'Letters, digits, spaces and . @ \' - _ only'),
    comment: z.string().trim().max(2000).default(''),
  })
  .strict()
  .refine((d) => d.action !== 'REJECT' || d.comment.length > 0, {
    path: ['comment'],
    message: 'A comment is required to reject a case',
  });
export type HumanDecisionBody = z.input<typeof HumanDecisionBody>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

export const HumanAction = z.object({
  id: Id,
  caseId: Id,
  runId: Id.nullable(),
  /** `human:<reviewer>` */
  actor: z.string().regex(/^human:.+$/),
  action: HumanDecisionAction,
  comment: z.string(),
  createdAt: IsoDateTime,
});
export type HumanAction = z.infer<typeof HumanAction>;

export const CaseSummary = z.object({
  id: Id,
  applicantName: z.string(),
  country: CountryCode,
  industry: Industry,
  status: CaseStatus,
  finalOutcome: FinalOutcome.nullable(),
  decidedBy: z.string().nullable(),
  latestRun: z
    .object({
      id: Id,
      mode: AutonomyMode,
      status: RunStatus,
      recommendation: Recommendation.nullable(),
      routingAction: RoutingAction.nullable(),
      riskScore: z.number().nullable(),
    })
    .nullable(),
  updatedAt: IsoDateTime,
});
export type CaseSummary = z.infer<typeof CaseSummary>;

export const ApiErrorCode = z.enum([
  'VALIDATION_ERROR',
  'INVALID_JSON',
  'NOT_FOUND',
  'CASE_NOT_FOUND',
  'RUN_NOT_FOUND',
  'CASE_NOT_REVIEWABLE',
  'CASE_NOT_EDITABLE',
  'CASE_NOT_AWAITING_HUMAN',
  'REVIEW_IN_PROGRESS',
  'INTERNAL_ERROR',
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCode>;

/** Every error response has this shape. */
export const ApiError = z.object({
  error: z.object({
    code: ApiErrorCode,
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;
