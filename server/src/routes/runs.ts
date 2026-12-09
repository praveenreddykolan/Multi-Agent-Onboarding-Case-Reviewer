import { RunIdParams } from '@app/shared';
import { Router } from 'express';
import type { SqliteReviewStore } from '../db/index.js';
import { HttpError } from '../http/errors.js';
import { parse } from '../http/validate.js';

export function runsRouter(deps: { store: SqliteReviewStore }): Router {
  const { store } = deps;
  const router = Router();

  const getRun = (runId: string) => {
    const run = store.getRun(runId);
    if (!run) throw new HttpError(404, 'RUN_NOT_FOUND', `Run ${runId} not found`);
    return run;
  };

  /** The run with every agent attempt, failed ones included. */
  router.get('/:runId', (req, res) => {
    const { runId } = parse(RunIdParams, req.params, 'params');
    res.json({ run: getRun(runId), agentResults: store.getAgentResults(runId) });
  });

  /** Every step of the run, in order. */
  router.get('/:runId/trace', (req, res) => {
    const { runId } = parse(RunIdParams, req.params, 'params');
    getRun(runId);
    res.json({ items: store.getTrace(runId) });
  });

  return router;
}
