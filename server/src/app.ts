import cors from 'cors';
import express from 'express';
import type { SqliteReviewStore } from './db/index.js';
import { errorHandler, notFound } from './http/errorHandler.js';
import type { Supervisor } from './orchestration/index.js';
import { casesRouter } from './routes/cases.js';
import { devRouter } from './routes/dev.js';
import { runsRouter } from './routes/runs.js';
import { CaseService } from './services/caseService.js';

export interface AppDeps {
  store: SqliteReviewStore;
  supervisor: Supervisor;
  clock?: () => Date;
  corsOrigin?: string;
  enableDevRoutes?: boolean;
}

export function createApp(deps: AppDeps) {
  const clock = deps.clock ?? (() => new Date());
  const cases = new CaseService(deps.store, clock);
  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: deps.corsOrigin ?? 'http://localhost:5173' }));
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', time: clock().toISOString() });
  });
  app.use('/api/cases', casesRouter({ store: deps.store, cases, supervisor: deps.supervisor }));
  app.use('/api/runs', runsRouter({ store: deps.store }));
  if (deps.enableDevRoutes) app.use('/api/dev', devRouter({ store: deps.store, clock }));

  app.use('/api', notFound);
  app.use(errorHandler);
  return app;
}
