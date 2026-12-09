import { ApiError, ReviewRun, type RunEvent } from '@app/shared';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { SqliteReviewStore, openDatabase, sampleCases, seedSampleCases } from '../src/db/index.js';
import { MockLLM } from '../src/llm/index.js';
import { Supervisor } from '../src/orchestration/index.js';

const NOW = new Date('2026-12-01T09:00:00Z');

function setup() {
  const store = new SqliteReviewStore(openDatabase(':memory:'));
  seedSampleCases(store, NOW);
  const supervisor = new Supervisor({
    store,
    llm: new MockLLM({ sleep: async () => {}, forceFail: [{ caseId: 'case-agent-failure', agentId: 'identity' }] }),
    clock: () => NOW,
    sleep: async () => {},
  });
  const app = createApp({ store, supervisor, clock: () => NOW, enableDevRoutes: true });
  return { app, store };
}

let app: ReturnType<typeof setup>['app'];
let store: SqliteReviewStore;
beforeEach(() => {
  ({ app, store } = setup());
});

const validCase = () => ({
  applicantName: 'Test Co Ltd',
  registrationNumber: '12345678',
  country: 'GB',
  industry: 'SOFTWARE',
  incorporationDate: '2015-01-01',
  address: { line1: '1 Road', city: 'York', postalCode: 'YO1 7HH', country: 'GB' },
  expectedMonthlyVolume: 10_000,
  beneficialOwners: [{ name: 'Ann Lee', dob: '1980-01-01', nationality: 'GB', ownershipPct: 100 }],
});

/** Checks the standard error shape and returns it. */
function expectError(body: unknown, code: string) {
  const parsed = ApiError.parse(body);
  expect(parsed.error.code).toBe(code);
  return parsed.error;
}

const review = (id: string, mode: string) =>
  request(app).post(`/api/cases/${id}/reviews?wait=true`).send({ mode });

describe('seed', () => {
  it('adds 5 sample cases, and seeding again adds nothing', () => {
    expect(store.countCases()).toBe(5);
    expect(seedSampleCases(store, NOW)).toEqual({ inserted: [], skipped: sampleCases(NOW).map((s) => s.id) });
  });

  it.each([
    ['case-clean', 'APPROVE', 'DECIDED'],
    ['case-missing-docs', 'REQUEST_INFO', 'NEEDS_INFO'],
    ['case-name-mismatch', 'ESCALATE', 'AWAITING_HUMAN'],
    ['case-high-risk', 'ESCALATE', 'AWAITING_HUMAN'],
    ['case-agent-failure', 'ESCALATE', 'AWAITING_HUMAN'],
  ])('%s -> %s, then %s in EXCEPTIONS_ONLY mode', async (id, recommendation, status) => {
    const res = await review(id, 'EXCEPTIONS_ONLY');
    expect(res.status).toBe(200);
    const run = ReviewRun.parse(res.body.run);
    expect(run.recommendation?.recommendation).toBe(recommendation);
    expect(run.caseStatusAfter).toBe(status);
  });

  it('the agent-failure case fails all 3 identity attempts', async () => {
    const run = ReviewRun.parse((await review('case-agent-failure', 'EXCEPTIONS_ONLY')).body.run);
    expect(run.recommendation?.decisionRule).toBe('AGENT_ERROR');
    const detail = await request(app).get(`/api/runs/${run.id}`);
    const identity = detail.body.agentResults.filter((r: { agentId: string }) => r.agentId === 'identity');
    expect(identity.map((r: { status: string }) => r.status)).toEqual(['ERROR', 'ERROR', 'ERROR']);
  });
});

describe('GET /api/cases', () => {
  it('lists cases with their latest run', async () => {
    await review('case-clean', 'ALWAYS_HUMAN');
    const res = await request(app).get('/api/cases');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(5);
    const clean = res.body.items.find((c: { id: string }) => c.id === 'case-clean');
    expect(clean.latestRun).toMatchObject({ recommendation: 'APPROVE', routingAction: 'REFER_TO_HUMAN' });
  });

  it('filters by status and text, and pages', async () => {
    await review('case-clean', 'ALWAYS_HUMAN');
    expect((await request(app).get('/api/cases?status=AWAITING_HUMAN')).body.total).toBe(1);
    expect((await request(app).get('/api/cases?q=greenleaf')).body.items[0].id).toBe('case-missing-docs');
    expect((await request(app).get('/api/cases?q=%25')).body.total).toBe(0);
    const page = await request(app).get('/api/cases?limit=2&offset=4');
    expect(page.body.items).toHaveLength(1);
  });

  it('rejects bad query values', async () => {
    const res = await request(app).get('/api/cases?status=NOPE&limit=0');
    const error = expectError(res.body, 'VALIDATION_ERROR');
    expect(res.status).toBe(400);
    expect((error.details as { path: string }[]).map((d) => d.path).sort()).toEqual(['limit', 'status']);
  });
});

describe('POST /api/cases', () => {
  it('creates a submitted case with ids for owners and documents', async () => {
    const res = await request(app)
      .post('/api/cases')
      .send({ ...validCase(), documents: [{ type: 'proof_of_address', issueDate: '2026-11-01' }] });
    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/api/cases/${res.body.case.id}`);
    expect(res.body.case).toMatchObject({ status: 'SUBMITTED', autonomyModeOverride: null });
    expect(res.body.case.documents[0]).toMatchObject({ status: 'RECEIVED', expiryDate: null });
    expect(res.body.case.beneficialOwners[0].id).toMatch(/^own_/);
  });

  it('lists every invalid field', async () => {
    const res = await request(app)
      .post('/api/cases')
      .send({ ...validCase(), country: 'gb', incorporationDate: '01/01/2015', extra: 1 });
    expect(res.status).toBe(400);
    const error = expectError(res.body, 'VALIDATION_ERROR');
    const paths = (error.details as { path: string; message: string }[]).map((d) => d.path || d.message);
    expect(paths).toEqual(expect.arrayContaining(['country', 'incorporationDate']));
    expect(JSON.stringify(error.details)).toContain('extra');
  });

  it('answers malformed JSON with INVALID_JSON', async () => {
    const res = await request(app).post('/api/cases').set('content-type', 'application/json').send('{"oops"');
    expect(res.status).toBe(400);
    expectError(res.body, 'INVALID_JSON');
  });
});

describe('GET and PATCH /api/cases/:id', () => {
  it('returns the case, its runs and human actions', async () => {
    await review('case-clean', 'ALWAYS_HUMAN');
    const res = await request(app).get('/api/cases/case-clean');
    expect(res.status).toBe(200);
    expect(res.body.case.id).toBe('case-clean');
    expect(res.body.runs).toHaveLength(1);
    expect(res.body.humanActions).toEqual([]);
  });

  it('404s for an unknown case and 400s for a malformed id', async () => {
    expectError((await request(app).get('/api/cases/nope')).body, 'CASE_NOT_FOUND');
    expect((await request(app).get('/api/cases/bad%20id')).status).toBe(400);
  });

  it('updates only the given fields', async () => {
    const res = await request(app).patch('/api/cases/case-clean').send({ expectedMonthlyVolume: 5 });
    expect(res.status).toBe(200);
    expect(res.body.case.expectedMonthlyVolume).toBe(5);
    expect(res.body.case.documents).toHaveLength(3);
    expect(res.body.case.beneficialOwners).toHaveLength(2);
  });

  it('resubmits a case that needed info, and it can then pass', async () => {
    await review('case-missing-docs', 'EXCEPTIONS_ONLY');
    const current = (await request(app).get('/api/cases/case-missing-docs')).body.case;
    const documents = [
      ...current.documents.map(({ type, issueDate, expiryDate, extractedFields }: Record<string, unknown>) => ({
        type,
        issueDate,
        expiryDate,
        extractedFields,
      })),
      { type: 'proof_of_address', issueDate: '2026-11-20', extractedFields: { addressLine1: '22 Market Rd', postalCode: 'LS1 4AP' } },
      { type: 'bank_statement', issueDate: '2026-11-20', extractedFields: { accountHolder: 'Greenleaf Grocers Ltd' } },
    ];
    const patched = await request(app).patch('/api/cases/case-missing-docs').send({ documents });
    expect(patched.body.case.status).toBe('SUBMITTED');
    const run = (await review('case-missing-docs', 'EXCEPTIONS_ONLY')).body.run;
    expect(run.recommendation.recommendation).toBe('APPROVE');
  });

  it('refuses empty updates and edits to decided cases', async () => {
    expectError((await request(app).patch('/api/cases/case-clean').send({})).body, 'VALIDATION_ERROR');
    await review('case-clean', 'EXCEPTIONS_ONLY');
    const res = await request(app).patch('/api/cases/case-clean').send({ expectedMonthlyVolume: 1 });
    expect(res.status).toBe(409);
    expectError(res.body, 'CASE_NOT_EDITABLE');
  });
});

describe('POST /api/cases/:id/reviews', () => {
  it('returns 202 with links, and the run finishes in the background', async () => {
    const res = await request(app).post('/api/cases/case-clean/reviews').send({});
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: 'RUNNING', links: { trace: `/api/runs/${res.body.runId}/trace` } });
    await new Promise((r) => setTimeout(r, 20));
    expect((await request(app).get(`/api/runs/${res.body.runId}`)).body.run.status).toBe('COMPLETED');
  });

  it('refuses a case that is already decided, and a bad mode', async () => {
    await review('case-clean', 'EXCEPTIONS_ONLY');
    const again = await review('case-clean', 'EXCEPTIONS_ONLY');
    expect(again.status).toBe(409);
    expectError(again.body, 'CASE_NOT_REVIEWABLE');
    expectError((await review('case-high-risk', 'YOLO')).body, 'VALIDATION_ERROR');
  });

  it('404s for an unknown case', async () => {
    expectError((await review('nope', 'ALWAYS_HUMAN')).body, 'CASE_NOT_FOUND');
  });
});

describe('runs and trace', () => {
  it('returns the saved trace in order', async () => {
    const run = (await review('case-high-risk', 'ALWAYS_HUMAN')).body.run;
    const res = await request(app).get(`/api/runs/${run.id}/trace`);
    expect(res.status).toBe(200);
    const events: RunEvent[] = res.body.items;
    expect(events[0]?.type).toBe('run.started');
    expect(events.at(-1)?.type).toBe('run.completed');
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
  });

  it('404s for an unknown run', async () => {
    expectError((await request(app).get('/api/runs/nope/trace')).body, 'RUN_NOT_FOUND');
  });
});

describe('POST /api/cases/:id/decision', () => {
  it('lets a person approve a referred case', async () => {
    await review('case-name-mismatch', 'EXCEPTIONS_ONLY');
    const res = await request(app)
      .post('/api/cases/case-name-mismatch/decision')
      .send({ action: 'APPROVE', reviewer: 'alex', comment: 'Trading name confirmed by phone' });
    expect(res.status).toBe(200);
    expect(res.body.case).toMatchObject({ status: 'DECIDED', finalOutcome: 'APPROVED', decidedBy: 'human:alex' });
    const detail = await request(app).get('/api/cases/case-name-mismatch');
    expect(detail.body.humanActions[0]).toMatchObject({ action: 'APPROVE', actor: 'human:alex' });
    expect(detail.body.humanActions[0].runId).toBe(detail.body.runs[0].id);
  });

  it('needs a comment to reject', async () => {
    await review('case-high-risk', 'ALWAYS_HUMAN');
    const res = await request(app).post('/api/cases/case-high-risk/decision').send({ action: 'REJECT', reviewer: 'alex' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.error.details)).toContain('comment');
    const ok = await request(app)
      .post('/api/cases/case-high-risk/decision')
      .send({ action: 'REJECT', reviewer: 'alex', comment: 'Outside risk appetite' });
    expect(ok.body.case).toMatchObject({ finalOutcome: 'REJECTED', decidedBy: 'human:alex' });
  });

  it('only decides cases waiting for a person', async () => {
    const res = await request(app).post('/api/cases/case-clean/decision').send({ action: 'APPROVE', reviewer: 'alex' });
    expect(res.status).toBe(409);
    expectError(res.body, 'CASE_NOT_AWAITING_HUMAN');
  });
});

describe('dev routes and fallbacks', () => {
  it('resets to the sample cases', async () => {
    await request(app).post('/api/cases').send(validCase());
    const res = await request(app).post('/api/dev/reset');
    expect(res.status).toBe(200);
    expect(res.body.inserted).toHaveLength(5);
    expect(store.countCases()).toBe(5);
  });

  it('answers unknown API routes with NOT_FOUND', async () => {
    const res = await request(app).get('/api/nope');
    expect(res.status).toBe(404);
    expectError(res.body, 'NOT_FOUND');
  });
});

describe('interrupted reviews', () => {
  it('on restart, marks running reviews failed and refers their cases', async () => {
    const { store } = setup();
    const never = new Supervisor({
      store,
      llm: { model: 'stuck', complete: () => new Promise(() => {}) },
      config: { agentTimeoutMs: 60_000 },
    });
    const { runId } = never.start('case-clean');
    expect(store.recoverInterruptedRuns(NOW)).toEqual([runId]);
    expect(store.getRun(runId)).toMatchObject({ status: 'FAILED', caseStatusAfter: 'AWAITING_HUMAN' });
    expect(store.getCase('case-clean')?.status).toBe('AWAITING_HUMAN');
    expect(store.getTrace(runId).at(-1)?.type).toBe('run.failed');
  });
});
