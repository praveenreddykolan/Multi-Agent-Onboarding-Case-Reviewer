import {
  AgentResult,
  CaseSummary,
  HumanAction,
  type CaseListQuery,
  OnboardingCase,
  RecommendationResult,
  ReviewRun,
  RoutingDecision,
  RunEvent,
  type CaseStatus,
  type FinalOutcome,
} from '@app/shared';
import type { Db } from './connection.js';

export interface CaseStatusChange {
  status: CaseStatus;
  finalOutcome: FinalOutcome | null;
  decidedBy: string | null;
  updatedAt: string;
}

/** What the supervisor needs to read cases and save runs and their trace. */
export interface ReviewStore {
  getCase(caseId: string): OnboardingCase | null;
  insertCase(c: OnboardingCase): void;
  /** Validates the result, so an invalid status/outcome combination is never saved. */
  updateCaseStatus(caseId: string, change: CaseStatusChange): OnboardingCase;
  createRun(run: ReviewRun): void;
  finishRun(run: ReviewRun): void;
  getRun(runId: string): ReviewRun | null;
  saveAgentResult(runId: string, result: AgentResult, createdAt: string): void;
  getAgentResults(runId: string): AgentResult[];
  appendEvent(event: RunEvent): void;
  getTrace(runId: string): RunEvent[];
}

type RunRow = {
  id: string;
  case_id: string;
  mode: string;
  status: string;
  recommendation: string | null;
  routing: string | null;
  case_status_after: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
};

const json = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));

export class SqliteReviewStore implements ReviewStore {
  constructor(private readonly db: Db) {}

  getCase(caseId: string): OnboardingCase | null {
    const row = this.db.prepare('SELECT data FROM cases WHERE id = ?').get(caseId) as { data: string } | undefined;
    return row ? OnboardingCase.parse(JSON.parse(row.data)) : null;
  }

  insertCase(c: OnboardingCase): void {
    const valid = OnboardingCase.parse(c);
    this.db
      .prepare(
        'INSERT INTO cases (id, applicant_name, status, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(valid.id, valid.applicantName, valid.status, JSON.stringify(valid), valid.createdAt, valid.updatedAt);
  }

  updateCaseStatus(caseId: string, change: CaseStatusChange): OnboardingCase {
    const current = this.getCase(caseId);
    if (!current) throw new Error(`Case ${caseId} not found`);
    const next = OnboardingCase.parse({ ...current, ...change });
    this.db
      .prepare('UPDATE cases SET status = ?, data = ?, updated_at = ? WHERE id = ?')
      .run(next.status, JSON.stringify(next), next.updatedAt, caseId);
    return next;
  }

  createRun(run: ReviewRun): void {
    const r = ReviewRun.parse(run);
    this.db
      .prepare(
        `INSERT INTO runs (id, case_id, mode, status, recommendation, routing, case_status_after, error, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(r.id, r.caseId, r.mode, r.status, json(r.recommendation), json(r.routing), r.caseStatusAfter, r.error, r.startedAt, r.finishedAt);
  }

  finishRun(run: ReviewRun): void {
    const r = ReviewRun.parse(run);
    const changes = this.db
      .prepare(
        `UPDATE runs SET status = ?, recommendation = ?, routing = ?, case_status_after = ?, error = ?, finished_at = ?
         WHERE id = ?`,
      )
      .run(r.status, json(r.recommendation), json(r.routing), r.caseStatusAfter, r.error, r.finishedAt, r.id).changes;
    if (changes !== 1) throw new Error(`Run ${r.id} not found`);
  }

  getRun(runId: string): ReviewRun | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as RunRow | undefined;
    if (!row) return null;
    return ReviewRun.parse({
      id: row.id,
      caseId: row.case_id,
      mode: row.mode,
      status: row.status,
      recommendation: row.recommendation ? RecommendationResult.parse(JSON.parse(row.recommendation)) : null,
      routing: row.routing ? RoutingDecision.parse(JSON.parse(row.routing)) : null,
      caseStatusAfter: row.case_status_after,
      error: row.error,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    });
  }

  saveAgentResult(runId: string, result: AgentResult, createdAt: string): void {
    this.db
      .prepare('INSERT INTO agent_results (run_id, agent_id, attempt, status, data, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(runId, result.agentId, result.attempt, result.status, JSON.stringify(result), createdAt);
  }

  getAgentResults(runId: string): AgentResult[] {
    return (
      this.db
        .prepare('SELECT data FROM agent_results WHERE run_id = ? ORDER BY created_at, agent_id, attempt')
        .all(runId) as { data: string }[]
    ).map((r) => AgentResult.parse(JSON.parse(r.data)));
  }

  appendEvent(event: RunEvent): void {
    const e = RunEvent.parse(event);
    this.db
      .prepare('INSERT INTO run_events (run_id, seq, type, actor, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(e.runId, e.seq, e.type, e.actor, JSON.stringify(e.payload), e.createdAt);
  }

  getTrace(runId: string): RunEvent[] {
    return (
      this.db.prepare('SELECT * FROM run_events WHERE run_id = ? ORDER BY seq').all(runId) as {
        run_id: string;
        seq: number;
        type: string;
        actor: string;
        payload: string;
        created_at: string;
      }[]
    ).map((r) =>
      RunEvent.parse({
        runId: r.run_id,
        seq: r.seq,
        type: r.type,
        actor: r.actor,
        payload: JSON.parse(r.payload),
        createdAt: r.created_at,
      }),
    );
  }

  // -------------------------------------------------------------------------
  // Used by the API (not part of ReviewStore, which is what the supervisor needs)
  // -------------------------------------------------------------------------

  /** Replaces a whole case. Validated first. */
  saveCase(c: OnboardingCase): OnboardingCase {
    const valid = OnboardingCase.parse(c);
    const changes = this.db
      .prepare('UPDATE cases SET applicant_name = ?, status = ?, data = ?, updated_at = ? WHERE id = ?')
      .run(valid.applicantName, valid.status, JSON.stringify(valid), valid.updatedAt, valid.id).changes;
    if (changes !== 1) throw new Error(`Case ${valid.id} not found`);
    return valid;
  }

  listCases(query: CaseListQuery): { items: CaseSummary[]; total: number } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.status) {
      where.push('status = ?');
      params.push(query.status);
    }
    if (query.q) {
      where.push("(applicant_name LIKE ? ESCAPE '\\' OR id LIKE ? ESCAPE '\\')");
      const like = `%${query.q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      params.push(like, like);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM cases ${clause}`).get(...params) as { n: number }).n;
    const rows = this.db
      .prepare(`SELECT data FROM cases ${clause} ORDER BY updated_at DESC, id LIMIT ? OFFSET ?`)
      .all(...params, query.limit, query.offset) as { data: string }[];
    const items = rows.map((r) => {
      const c = OnboardingCase.parse(JSON.parse(r.data));
      const run = this.getLatestRun(c.id);
      return CaseSummary.parse({
        id: c.id,
        applicantName: c.applicantName,
        country: c.country,
        industry: c.industry,
        status: c.status,
        finalOutcome: c.finalOutcome,
        decidedBy: c.decidedBy,
        latestRun: run && {
          id: run.id,
          mode: run.mode,
          status: run.status,
          recommendation: run.recommendation?.recommendation ?? null,
          routingAction: run.routing?.action ?? null,
          riskScore: run.recommendation?.riskScore ?? null,
        },
        updatedAt: c.updatedAt,
      });
    });
    return { items, total };
  }

  /** Newest first. */
  listRuns(caseId: string): ReviewRun[] {
    const ids = this.db
      .prepare('SELECT id FROM runs WHERE case_id = ? ORDER BY started_at DESC, rowid DESC')
      .all(caseId) as { id: string }[];
    return ids.map((r) => this.getRun(r.id)!);
  }

  getLatestRun(caseId: string): ReviewRun | null {
    const row = this.db
      .prepare('SELECT id FROM runs WHERE case_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1')
      .get(caseId) as { id: string } | undefined;
    return row ? this.getRun(row.id) : null;
  }

  insertHumanAction(action: HumanAction): void {
    const a = HumanAction.parse(action);
    this.db
      .prepare(
        'INSERT INTO human_actions (id, case_id, run_id, actor, action, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(a.id, a.caseId, a.runId, a.actor, a.action, a.comment, a.createdAt);
  }

  listHumanActions(caseId: string): HumanAction[] {
    return (
      this.db
        .prepare('SELECT * FROM human_actions WHERE case_id = ? ORDER BY created_at, rowid')
        .all(caseId) as {
        id: string;
        case_id: string;
        run_id: string | null;
        actor: string;
        action: string;
        comment: string;
        created_at: string;
      }[]
    ).map((r) =>
      HumanAction.parse({
        id: r.id,
        caseId: r.case_id,
        runId: r.run_id,
        actor: r.actor,
        action: r.action,
        comment: r.comment,
        createdAt: r.created_at,
      }),
    );
  }

  /** Runs, cases and traces left mid-review by a crash or restart. */
  recoverInterruptedRuns(now: Date): string[] {
    const stuck = this.db.prepare("SELECT id FROM runs WHERE status = 'RUNNING'").all() as { id: string }[];
    const at = now.toISOString();
    const error = 'Interrupted: the server stopped during the review';
    for (const { id } of stuck) {
      this.db.transaction(() => {
        const run = this.getRun(id)!;
        const current = this.getCase(run.caseId);
        let caseStatusAfter = current?.status ?? null;
        const seq =
          (this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM run_events WHERE run_id = ?').get(id) as { s: number }).s;
        let next = seq;
        if (current?.status === 'IN_REVIEW') {
          caseStatusAfter = this.updateCaseStatus(current.id, {
            status: 'AWAITING_HUMAN',
            finalOutcome: null,
            decidedBy: null,
            updatedAt: at,
          }).status;
          this.appendEvent({
            runId: id,
            seq: ++next,
            type: 'case.updated',
            actor: 'supervisor',
            payload: { from: 'IN_REVIEW', to: 'AWAITING_HUMAN', finalOutcome: null, decidedBy: null, reason: error },
            createdAt: at,
          });
        }
        this.finishRun({ ...run, status: 'FAILED', error, caseStatusAfter, finishedAt: at });
        this.appendEvent({
          runId: id,
          seq: ++next,
          type: 'run.failed',
          actor: 'supervisor',
          payload: { error, caseStatusAfter },
          createdAt: at,
        });
      })();
    }
    return stuck.map((r) => r.id);
  }

  countCases(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM cases').get() as { n: number }).n;
  }

  /** Deletes everything. For dev reset and tests. */
  clearAll(): void {
    this.db.transaction(() => {
      for (const t of ['run_events', 'agent_results', 'human_actions', 'runs', 'cases']) {
        this.db.prepare(`DELETE FROM ${t}`).run();
      }
    })();
  }
}
