import { Router } from 'express';
import { seedSampleCases, type SqliteReviewStore } from '../db/index.js';
import { HttpError } from '../http/errors.js';

/** Development helpers. Not mounted in production unless ENABLE_DEV_ROUTES=true. */
export function devRouter(deps: { store: SqliteReviewStore; clock: () => Date }): Router {
  const router = Router();

  /** Deletes all data and re-adds the sample cases. */
  router.post('/reset', (_req, res) => {
    const running = deps.store.listCases({ status: 'IN_REVIEW', limit: 1, offset: 0 }).total;
    if (running > 0) throw new HttpError(409, 'REVIEW_IN_PROGRESS', 'Wait for running reviews to finish');
    res.json(seedSampleCases(deps.store, deps.clock(), { reset: true }));
  });

  return router;
}
