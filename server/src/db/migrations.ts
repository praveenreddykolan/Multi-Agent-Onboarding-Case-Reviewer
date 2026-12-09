/**
 * Schema changes, applied in order and recorded in `schema_migrations`.
 * Never edit a migration that has shipped: add a new one.
 */
export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: 'reviews_and_trace',
    sql: `
      -- The full case is kept as JSON in "data"; the columns beside it are
      -- copies for filtering and must stay in step with it.
      CREATE TABLE cases (
        id             TEXT PRIMARY KEY,
        applicant_name TEXT NOT NULL,
        status         TEXT NOT NULL,
        data           TEXT NOT NULL,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL
      );
      CREATE INDEX cases_status ON cases(status);

      CREATE TABLE runs (
        id                TEXT PRIMARY KEY,
        case_id           TEXT NOT NULL REFERENCES cases(id),
        mode              TEXT NOT NULL CHECK (mode IN ('ALWAYS_HUMAN', 'EXCEPTIONS_ONLY')),
        status            TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
        recommendation    TEXT,            -- RecommendationResult JSON
        routing           TEXT,            -- RoutingDecision JSON
        case_status_after TEXT,
        error             TEXT,
        started_at        TEXT NOT NULL,
        finished_at       TEXT
      );
      CREATE INDEX runs_case ON runs(case_id, started_at);

      -- Every attempt of every specialist agent, including failed ones.
      CREATE TABLE agent_results (
        run_id     TEXT NOT NULL REFERENCES runs(id),
        agent_id   TEXT NOT NULL,
        attempt    INTEGER NOT NULL,
        status     TEXT NOT NULL,
        data       TEXT NOT NULL,          -- AgentResult JSON
        created_at TEXT NOT NULL,
        PRIMARY KEY (run_id, agent_id, attempt)
      );

      -- The trace: every step of a run, in order.
      CREATE TABLE run_events (
        run_id     TEXT NOT NULL REFERENCES runs(id),
        seq        INTEGER NOT NULL,
        type       TEXT NOT NULL,
        actor      TEXT NOT NULL,
        payload    TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      );
    `,
  },
  {
    version: 2,
    name: 'human_actions',
    sql: `
      -- Decisions made by people on cases that were waiting for them.
      CREATE TABLE human_actions (
        id         TEXT PRIMARY KEY,
        case_id    TEXT NOT NULL REFERENCES cases(id),
        run_id     TEXT REFERENCES runs(id),
        actor      TEXT NOT NULL,
        action     TEXT NOT NULL CHECK (action IN ('APPROVE', 'REJECT', 'REQUEST_INFO')),
        comment    TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX human_actions_case ON human_actions(case_id, created_at);
    `,
  },
];
