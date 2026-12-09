import {
  CaseIdParams,
  CaseListQuery,
  CreateCaseBody,
  HumanDecisionBody,
  StartReviewBody,
  StartReviewQuery,
  UpdateCaseBody,
} from '@app/shared';
import { Router } from 'express';
import type { SqliteReviewStore } from '../db/index.js';
import { parse } from '../http/validate.js';
import type { Supervisor } from '../orchestration/index.js';
import type { CaseService } from '../services/caseService.js';

export function casesRouter(deps: { store: SqliteReviewStore; cases: CaseService; supervisor: Supervisor }): Router {
  const { store, cases, supervisor } = deps;
  const router = Router();

  router.get('/', (req, res) => {
    const query = parse(CaseListQuery, req.query, 'query');
    const { items, total } = store.listCases(query);
    res.json({ items, total, limit: query.limit, offset: query.offset });
  });

  router.post('/', (req, res) => {
    const body = parse(CreateCaseBody, req.body, 'body');
    const created = cases.create(body);
    res.status(201).location(`/api/cases/${created.id}`).json({ case: created });
  });

  router.get('/:id', (req, res) => {
    const { id } = parse(CaseIdParams, req.params, 'params');
    res.json({ case: cases.get(id), runs: store.listRuns(id), humanActions: store.listHumanActions(id) });
  });

  router.patch('/:id', (req, res) => {
    const { id } = parse(CaseIdParams, req.params, 'params');
    const body = parse(UpdateCaseBody, req.body, 'body');
    res.json({ case: cases.update(id, body) });
  });

  /** Starts a review. Returns 202 at once, or the finished run with `?wait=true`. */
  router.post('/:id/reviews', async (req, res) => {
    const { id } = parse(CaseIdParams, req.params, 'params');
    const { wait } = parse(StartReviewQuery, req.query, 'query');
    const body = parse(StartReviewBody, req.body, 'body');
    const { runId, done } = supervisor.start(id, { mode: body.mode });
    res.location(`/api/runs/${runId}`);
    if (wait) {
      res.json({ run: await done });
    } else {
      done.catch((err) => console.error(`Review ${runId} failed to save:`, err));
      res.status(202).json({ runId, status: 'RUNNING', links: { run: `/api/runs/${runId}`, trace: `/api/runs/${runId}/trace` } });
    }
  });

  router.get('/:id/runs', (req, res) => {
    const { id } = parse(CaseIdParams, req.params, 'params');
    cases.get(id);
    res.json({ items: store.listRuns(id) });
  });

  /** A person approves, rejects or asks for more information. */
  router.post('/:id/decision', (req, res) => {
    const { id } = parse(CaseIdParams, req.params, 'params');
    const body = parse(HumanDecisionBody, req.body, 'body');
    res.json(cases.decide(id, body));
  });

  return router;
}
