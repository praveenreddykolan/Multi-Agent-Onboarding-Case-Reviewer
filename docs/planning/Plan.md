# Multi-Agent Onboarding Case Reviewer: Plan

Status: Draft v1.1. Section 5 was revised to the built agent lineup (document, identity, risk, recommendation).
Date: 2026-12-09

---

## 1. Goal

Build a web app that reviews **onboarding cases**, for example a new business customer applying for an account (KYC/KYB-style). A **supervisor** sends each case to **three specialist agents** (document, identity, risk), which each return structured findings. A fourth agent, the **recommendation agent**, reads only those results and turns them into a recommendation: **Approve / Reject / Request More Info / Escalate**. The supervisor then applies the autonomy mode.

The app runs in two **autonomy modes**:

1. **`ALWAYS_HUMAN`:** the agents recommend, and a person approves every case.
2. **`EXCEPTIONS_ONLY`:** the supervisor's rules (plain code, not AI) apply routine outcomes, and only exceptions go to a person.

In both modes **the AI only recommends and never acts** (see section 6).

Constraints:
- **Stack:** React (frontend), Express (backend), SQLite (storage).
- **No real LLM and no API keys.** A deterministic **mock LLM** produces the agent "reasoning". It sits behind a provider interface so a real model can be added later without touching agent code.

### Non-goals (v1)
- Real document OCR, real sanctions lists, or real identity verification.
- Authentication and multi-tenant setup. A simple role switch (Reviewer / Admin) in the UI is enough.
- Deployment to production. Local dev only.

---

## 2. Tech Stack

| Layer | Choice | Notes |
|---|---|---|
| Frontend | React 18 + Vite + TypeScript | React Router, TanStack Query for server state |
| UI | Tailwind CSS (or plain CSS modules) | Keep it lightweight |
| Live updates | Server-Sent Events (SSE) | Streams the agent trace to the UI as it runs |
| Backend | Node 20 + Express + TypeScript | `zod` validates requests and agent outputs |
| Database | SQLite via `better-sqlite3` | Synchronous and simple. One file: `data/app.db` |
| Migrations | Plain SQL files plus a small runner | No ORM needed |
| Mock LLM | In-house module | Deterministic, seeded, with simulated latency |
| Tests | Vitest (server and client), Supertest (API), Playwright (one e2e smoke test) | |
| Repo | npm workspaces monorepo | `client/`, `server/`, `shared/` |

---

## 3. Repository Layout (target)

```
/
├─ client/                 # React app (Vite)
│  └─ src/
│     ├─ pages/            # CaseList, CaseDetail, NewCase, Settings, AuditLog
│     ├─ components/       # AgentTimeline, FindingCard, DecisionPanel, ModeToggle...
│     ├─ api/              # typed fetch + SSE hooks
│     └─ types/            # re-exports from shared/
├─ server/
│  └─ src/
│     ├─ app.ts            # express setup
│     ├─ routes/           # cases, runs, decisions, settings, audit, stream
│     ├─ db/               # connection, migrations/, seed.ts
│     ├─ agents/
│     │  ├─ documentAgent.ts
│     │  ├─ identityAgent.ts
│     │  ├─ riskAgent.ts
│     │  ├─ recommendationAgent.ts
│     │  ├─ defineSpecialist.ts  # shared wrapper: validate, status, LLM summary, ERROR handling
│     │  ├─ referenceData.ts     # watchlist, required docs, thresholds
│     │  ├─ util.ts              # name matching, dates
│     │  └─ types.ts             # agent interfaces
│     ├─ llm/
│     │  ├─ LLMProvider.ts # interface
│     │  ├─ MockLLM.ts     # deterministic implementation
│     │  ├─ random.ts      # seeded PRNG
│     │  └─ templates.ts   # phrasing templates per agent and finding code
│     ├─ orchestration/    # supervisor, run state machine, event bus, autonomy policy
│     └─ services/         # caseService, auditService
├─ shared/                 # zod schemas + TS types used by client and server
├─ data/                   # sqlite file (gitignored) + fixture JSON
└─ docs/planning/Plan.md
```

---

## 4. Domain Model

### 4.1 Onboarding Case
A case represents one applicant (a business), with:
- Applicant profile: legal name, registration number, country, industry, incorporation date, address, expected monthly volume.
- Beneficial owners (UBOs): name, DOB, nationality, ownership %.
- Documents (metadata only, no real files in v1): type (`certificate_of_incorporation`, `proof_of_address`, `id_document`, `bank_statement`), issue date, expiry date, extracted fields (JSON), status.

### 4.2 Case lifecycle (state machine)

```
DRAFT → SUBMITTED → IN_REVIEW → (AWAITING_HUMAN) → DECIDED
                                       │
                                       └→ NEEDS_INFO → SUBMITTED (resubmission)
```

- `IN_REVIEW`: an agent run is in progress.
- `AWAITING_HUMAN`: the supervisor has a recommendation that needs a human. This always happens in `ALWAYS_HUMAN` mode, and only for exceptions in `EXCEPTIONS_ONLY` mode.
- `DECIDED`: final outcome is `APPROVED` or `REJECTED`, plus `decided_by` (`supervisor` | `human:<name>`).

---

## 5. Agents

Three **specialist agents** inspect the case. They are independent and run in parallel. The **recommendation agent** runs after them and sees **only their results, never the case**. Its input type has no case field, so this is enforced by the compiler.

```ts
interface SpecialistAgent {
  id: 'document' | 'identity' | 'risk';
  run(ctx: SpecialistContext): Promise<AgentResult>;   // ctx: case, reference data, llm, now, seed, attempt, signal
}

interface RecommendationAgent {
  id: 'recommendation';
  run(input: { results: Record<SpecialistAgentId, AgentResult>; llm; seed; policy? }): Promise<RecommendationResult>;
}
```

The schemas live in `shared/src/agent.ts` and `shared/src/recommendation.ts`:
- `AgentResult` holds `status` (PASS/WARN/FAIL/ERROR), `confidence`, `findings`, the LLM `summary`, `durationMs`, `attempt`, and `error` (set only on ERROR). Only the risk agent sets `riskScore`.
- `Finding` holds `code`, `severity`, `message`, `evidence`, and `hardStop`. Each agent may only emit its own codes, and the schema enforces this.

Agents combine **deterministic rule checks** (which produce the findings) with **mock-LLM text** (which produces the summary and explanation). Decisions come only from the rules. The "LLM" only writes the explanation, so results are reproducible and testable.

A specialist's status follows from its findings: FAIL on any hard stop or high/critical finding, WARN on low/medium, otherwise PASS. Any exception, including an LLM failure or timeout, becomes an `ERROR` result instead of being thrown. The error text carries the LLM error code (e.g. `LLMError[INJECTED_FAILURE]`), so the supervisor can decide whether to retry.

### Agent 1: Document Agent
- Required documents present: certificate of incorporation, proof of address and ID document. A bank statement is also required when expected volume is above 100k/month. Missing → `DOC_MISSING`.
- Expiry date in the past → `DOC_EXPIRED`. Proof of address or bank statement older than 90 days → `DOC_STALE`.
- Required extracted fields present → `DOC_FIELD_MISSING`.
- Documents agree with the application: company name (fuzzy match), registration number and postal code → `NAME_MISMATCH`, `REGISTRATION_MISMATCH`, `ADDRESS_MISMATCH`.
- Confidence goes down by 0.05 for each unreadable field.

### Agent 2: Identity Agent
- Screens the company and every owner against the **mock watchlist** with Jaro-Winkler name matching. A score of 0.92 or more is a match: a sanctions match gives `SANCTION_HIT` (critical, hard stop), and a PEP match gives `PEP_MATCH` (high).
- **Near-miss** (0.85–0.92): no finding, but confidence drops by 0.15, to below the 0.85 needed to auto-approve. A name one letter away from a sanctioned person therefore always reaches a human.
- Ownership: owners must exist and total ≤ 100% (`OWNERSHIP_INVALID`). Someone must hold ≥ 25% (`NO_CONTROLLING_OWNER`). Each owner needs a sensible date of birth and an age of at least 18 (`OWNER_DATA_INVALID`).
- The ID document's holder must be a declared owner → `ID_NAME_MISMATCH`.

### Agent 3: Risk Agent
- Produces the **inherent risk score (0–100)**. It starts at 10 and adds points:

| Factor | Points | Finding |
|---|---|---|
| Company registered in a high-risk country | +40 | `HIGH_RISK_COUNTRY` (high) |
| Owner is a national of a high-risk country | +20 each | `HIGH_RISK_COUNTRY` (high) |
| Medium-risk industry (financial services) | +10 | `HIGH_RISK_INDUSTRY` (low) |
| High-risk industry (crypto, gambling) | +25 | `HIGH_RISK_INDUSTRY` (medium) |
| Prohibited industry (arms) | +50 | `PROHIBITED_INDUSTRY` (critical, hard stop) |
| Company under 6 months old | +15 | `COMPANY_TOO_NEW` (medium) |
| Under 24 months old and volume above 250k | +15 | `VOLUME_ABOVE_LIMIT` (medium) |

- An incorporation date in the future gives `INCORPORATION_DATE_INVALID` and confidence 0.7.

### Agent 4: Recommendation Agent (outputs only)
- **Overall risk** is the risk agent's score plus points for each document or identity finding (low +2, medium +5, high +15, critical +30), capped at 100. It is null if the risk agent errored.
- **Confidence** is the lowest specialist confidence, or 0 if any agent errored.
- Applies the decision matrix below and records which rule fired (`decisionRule`) and the findings behind it (`reasons`).
- The mock LLM writes the rationale. If that call fails, a plain fallback rationale is used (`rationaleSource: 'fallback'`), because the decision never depends on the LLM.

#### Decision matrix (first match wins; thresholds configurable)
| # | Condition | Rule | Recommendation |
|---|---|---|---|
| 1 | Any `hardStop` finding | `HARD_STOP` | REJECT (always needs human confirmation in both modes) |
| 2 | Any specialist `ERROR` | `AGENT_ERROR` | ESCALATE |
| 3 | Any high/critical finding the applicant cannot fix | `HIGH_SEVERITY` | ESCALATE |
| 4 | Overall risk ≥ 70 | `HIGH_RISK` | ESCALATE |
| 5 | Any `DOC_MISSING` / `DOC_EXPIRED` / `DOC_STALE` / `DOC_FIELD_MISSING` | `MISSING_INFO` | REQUEST_INFO |
| 6 | Risk < 30, only info/low findings, every confidence ≥ 0.85 | `LOW_RISK` | APPROVE |
| 7 | Otherwise | `DEFAULT_ESCALATE` | ESCALATE |

Document problems are excluded from rule 3 so that, for example, an expired ID leads to "request info" and not to escalation.

### Supervisor (orchestration, not an agent)
1. **Dispatch:** run the three specialists in parallel, with a per-agent timeout (AbortSignal, e.g. 10 s) and one retry on `ERROR` (`attempt: 2` gives a new LLM seed).
2. **Recommend:** pass the three results to the recommendation agent.
3. **Route:** apply the active **autonomy mode** to the recommendation, either finalizing or sending to a human.
4. **Record:** persist results and events, and emit them to the UI.

---

## 6. Autonomy Modes

**Principle: the AI only recommends and never acts.** The agents produce findings and a recommendation. The only code that changes a case is the **supervisor**, which is plain rule-based code, not AI. The trace schema enforces this: an event that changes a case (`case.updated`) or routes it (`routing.decided`) can only be recorded with actor `supervisor`.

The mode comes from, in order: the run request, then the case's `autonomyModeOverride`, then the default (`ALWAYS_HUMAN`). The mode in effect is stored on each run.

| Aspect | `ALWAYS_HUMAN` | `EXCEPTIONS_ONLY` |
|---|---|---|
| Who finalizes | Always a person | The supervisor's rules for routine outcomes; a person for everything else |
| After run | Case → `AWAITING_HUMAN` with the recommendation | All checks pass: APPROVE → `DECIDED` (by `supervisor`), REQUEST_INFO → `NEEDS_INFO`. Otherwise → `AWAITING_HUMAN` |
| What counts as an exception | n/a (every case goes to a person) | REJECT or ESCALATE recommended; any hard stop; any agent failed after retries; confidence < 0.85; APPROVE with risk ≥ 30 or unknown |
| Never | — | **Rules never reject.** Only a person can, and the case schema refuses `decidedBy: supervisor` with `REJECTED` |
| Audit | Routing decision and every step in the trace | Every guardrail check (passed or not) saved in `routing.checks` |

The routing rules live in one pure function, `orchestration/routingPolicy.ts`:
`routeRecommendation(recommendation, mode, policy) → { action: 'APPLY' | 'REFER_TO_HUMAN', checks[], reasons[] }`.
These guardrails repeat some of the recommendation agent's own rules on purpose, so a case never bypasses a person just because of the AI's output.

**Retries and failures:** each specialist gets up to 2 retries (3 attempts), with a 10 s timeout per attempt and 250 ms × attempt backoff. An agent that still fails leads to an `AGENT_ERROR` recommendation, so the case is referred to a person. If the review itself breaks, the run is marked `FAILED` and the case still goes to `AWAITING_HUMAN`.

Still to come with the API (M4): human decision endpoints, reversing a rule-applied decision, and step-through pauses.

---

## 7. Mock LLM

Purpose: give the app realistic "agent reasoning" with no network calls and no keys.

```ts
interface LLMProvider {
  readonly model: string;
  complete(req: { task: LLMTask; seed: string },
           opts?: { signal?: AbortSignal; onToken?: (chunk: string) => void }): Promise<LLMResponse>;
}
// LLMTask = { kind: 'summarize_findings', agentId, status, findings, subject }
//         | { kind: 'explain_recommendation', recommendation, decisionRule, riskScore, reasons }
// LLMResponse = { text, model, promptTokens, completionTokens, latencyMs }
```

Tasks are structured, not free-text prompts. A real provider would turn them into a prompt, and the mock fills templates from the same data.

`MockLLM` behaviour:
- **Deterministic:** the seed is `caseId|runId|agentId|attempt`, so the same input always produces the same text, latency and failure. A retry gets a new seed.
- **Template-driven:** each agent has a few phrasing templates per finding code. The seed picks a variant and fills it with case data. Example: *"The proof of address is dated {date}, which is {days} days old and exceeds the 90-day policy."*
- **Simulated latency:** 300–1500 ms (seeded), optionally streamed token by token over SSE for a realistic UI.
- **Failure injection:** a configurable error rate (default 0%, settable in dev) to exercise supervisor retries and the ERROR path.
- **Swappable:** `LLM_PROVIDER=mock` env var, default and only option in v1. A real provider can implement the same interface later.

---

## 8. Data Model (SQLite)

**Built (migration 1, `server/src/db/migrations.ts`):**

```sql
cases(id PK, applicant_name, status, data JSON /* full OnboardingCase */, created_at, updated_at)
runs(id PK, case_id FK, mode, status /* RUNNING|COMPLETED|FAILED */,
     recommendation JSON, routing JSON, case_status_after, error, started_at, finished_at)
agent_results(run_id FK, agent_id, attempt, status, data JSON, created_at)   -- every attempt, failed ones too
run_events(run_id FK, seq, type, actor, payload JSON, created_at)           -- the trace
```

A case is stored as one JSON document instead of separate owner and document tables. This keeps it in step with the shared schema, and `status` and `applicant_name` are copied into columns for filtering. The database is `data/app.db` (`DB_PATH` overrides it).

**Still to add:**

```sql
human_actions(id PK, case_id FK, run_id FK, actor, action
              -- APPROVE|REJECT|REQUEST_INFO|RERUN_AGENT|OVERRIDE_FINDING|REVERSE
              , comment, created_at)

run_events(id PK, run_id FK, seq, type, payload JSON, created_at)
              -- persisted trace; also what SSE streams

settings(key PK, value JSON)   -- default_mode, confidence_threshold, max_auto_risk, ...
watchlist(id PK, name, type)   -- SANCTION | PEP (fake data)
policies(key PK, value JSON)   -- min_company_age_months, prohibited_industries, ...
audit_log(id PK, actor, entity, entity_id, action, details JSON, created_at)
```

Seed data: about 12 fixture cases covering the main scenarios: clean approve, expired document, name mismatch, sanction hit, PEP, high-risk country, prohibited industry, bad ownership, borderline score, and an injected agent error.

---

## 9. API (Express)

**Built.** Request schemas are in `shared/src/api.ts`. Every body, query and path parameter is checked with zod, and bodies refuse unknown fields.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness |
| GET | `/api/cases?status=&q=&limit=&offset=` | List cases with their latest run's recommendation |
| POST | `/api/cases` | Create a case (with owners and documents) → 201 `SUBMITTED` |
| GET | `/api/cases/:id` | Case, all runs (newest first), human actions |
| PATCH | `/api/cases/:id` | Edit only the fields given; any edit sends the case back to `SUBMITTED`. Refused while `IN_REVIEW` or `DECIDED` |
| POST | `/api/cases/:id/reviews` | Start a review `{ mode? }` → 202 with links; `?wait=true` returns the finished run |
| GET | `/api/cases/:id/runs` | Runs for a case |
| POST | `/api/cases/:id/decision` | A person decides `{ action: APPROVE\|REJECT\|REQUEST_INFO, reviewer, comment }`. Only for `AWAITING_HUMAN` cases; rejecting needs a comment |
| GET | `/api/runs/:runId` | Run plus every agent attempt (failed ones too) |
| GET | `/api/runs/:runId/trace` | The saved trace, in order |
| POST | `/api/dev/reset` | Wipe and re-seed the 5 sample cases (dev only) |

**Still to add:** an SSE live stream of the trace (`/api/runs/:runId/stream`), re-running one agent, finding overrides, reversing a rule-applied outcome, and settings.

**Errors** always have the shape `{ error: { code, message, details? } }`. Validation errors list each problem as `{ path, message }`. Status codes: 400 for validation errors and bad JSON, 404 when something doesn't exist, 409 when the case is in the wrong state for the request, 500 for anything else (logged, with no internal details returned).

**Startup:** the environment is validated with zod (see `.env.example`). Reviews left running by a crash are marked `FAILED` and their cases referred to a person. An empty database is seeded with 5 sample cases: clean, missing docs, name mismatch, high risk, and agent failure (via `MOCK_LLM_FORCE_FAIL`).

---

## 10. Frontend (React)

### Pages
1. **Case Queue**: table with status chips, risk score, recommendation, mode badge, and filters. Tabs: *Awaiting me*, *In review*, *Auto-decided*, *All*.
2. **New Case / Edit Case**: form for profile, UBOs, and document metadata. A "Load sample scenario" dropdown fills it from fixtures.
3. **Case Detail** (main screen):
   - Header: applicant, status, active mode (with per-case override toggle), **Run Review** button.
   - **Agent Timeline**: live view from SSE. Supervisor at the top, four agent lanes showing status, spinners, streamed reasoning text, and findings as they arrive.
   - **Findings panel**: grouped by agent and severity, with an override action.
   - **Decision panel**: supervisor recommendation, risk gauge, confidence, rationale, and the guardrails checked. Approve / Reject / Request Info buttons appear when the case is awaiting a human. A **Reverse** button appears on auto-decided cases.
   - **History**: previous runs and human actions.
4. **Settings**: default autonomy mode, confidence threshold, max auto-approve risk, step-through toggle, mock-LLM latency and error-rate sliders, and policy values.
5. **Audit Log**: filterable list.

### State
- TanStack Query for REST data. A `useRunStream(runId)` hook wraps `EventSource` and folds events into local timeline state.
- When the run completes, invalidate the case query.

---

## 11. Orchestration Flow (one run)

```
POST /cases/:id/runs
  └─ Supervisor.start(case, mode)
       ├─ emit run.started, supervisor.plan
       ├─ Promise.all([Document, Identity, Risk])   (timeouts + 1 retry; agents never throw)
       │     each: rules → findings → MockLLM summary → persist → emit
       ├─ [ALWAYS_HUMAN + step-through, not built yet] → emit run.paused, wait for /continue
       ├─ Recommendation agent (specialist results only) → decision matrix → MockLLM rationale
       ├─ routeRecommendation(...) → APPLY | REFER_TO_HUMAN   (supervisor rules, not AI)
       ├─ update case status / outcome, write audit_log
       └─ emit autonomy.routed, run.completed
```

Runs execute in-process: an async job started from the request, with the request returning `202 { runId }`. Each event is written to `run_events` **before** it is broadcast, so a client that reconnects can replay with `Last-Event-ID`.

---

## 12. Testing Strategy

- **Unit:** each agent's rules (per finding code), MockLLM determinism (same seed gives the same text), decision matrix, `routeRecommendation` (truth table for both modes, covering hard stops, thresholds, and the never-auto-reject rule).
- **Integration (Supertest + temp SQLite):** create case → run → assert final status for each seeded scenario in **both** modes.
- **Golden tests:** snapshot the full aggregate output for each fixture case to catch accidental rule drift.
- **E2E (Playwright, 1–2 flows):** `ALWAYS_HUMAN`: run, wait for the human, approve. `EXCEPTIONS_ONLY`: a clean case is approved by rule and a sanction case escalates.

---

## 13. Milestones

| # | Milestone | Deliverables |
|---|---|---|
| M0 | Scaffolding | Monorepo, Vite + Express + TS, lint/format, `npm run dev` starts both, SQLite connection + migration runner |
| M1 | Data & API base | Schema, seed fixtures, Cases CRUD, Settings API, Case Queue + New Case pages |
| M2 | Mock LLM + Agents | `LLMProvider`, `MockLLM`, 4 agents with rules and unit tests |
| M3 | Supervisor & orchestration | Parallel dispatch, timeouts/retry, aggregation, decision matrix, run persistence, events |
| M4 | Autonomy modes | `routeRecommendation` ✅, per-case override ✅, step-through pause/continue, human decision endpoints, reverse |
| M5 | Live UI | SSE stream, Agent Timeline, Findings + Decision panels, History |
| M6 | Audit & polish | Audit log page, finding overrides, error states, empty states, dev reset |
| M7 | Hardening | Integration + golden + e2e tests, README with demo script |

Suggested order of value: M0 → M2 → M3 → M4 gives a working backend demo from the CLI or Postman. M5 then makes it visual.

---

## 14. Key Design Decisions & Rationale

1. **Rules decide, the mock LLM explains.** This keeps outcomes deterministic and testable without a real model. A real LLM can later add judgement behind the same interface.
2. **The AI only recommends; rules never reject.** Even in `EXCEPTIONS_ONLY` mode, adverse decisions need a human. This is a common compliance expectation.
3. **Autonomy is a pure policy function.** One place to reason about and test. The mode in effect is stored per run for audit.
4. **Persist events before streaming.** The UI can reconnect or replay, and the audit trail is the same as what the user saw.
5. **SQLite + better-sqlite3.** No setup, fast, synchronous API that keeps the code simple for a single-node demo.

---

## 15. Risks & Open Questions

- **Onboarding domain:** this plan assumes **business customer (KYB)** onboarding. If the target is employee or vendor onboarding, the agent rules change but the architecture stays the same. *Needs confirmation.*
- **Document uploads:** v1 uses metadata only. Should v2 accept file uploads with mocked extraction?
- **Step-through granularity:** pause after the parallel stage only, or after each agent?
- **Reverse window for auto-decisions:** default 24h? Configurable?
- **Concurrency:** in-process jobs are fine for a demo. A queue would be needed for scale (out of scope).
- **Roles:** is a single "reviewer" persona enough, or are separate Reviewer and Admin views needed?

---

## 16. Definition of Done (v1)

- `npm install && npm run dev` starts the client and server with a seeded DB, with no env vars or API keys.
- Every seeded scenario produces the expected recommendation, and the expected routing in both autonomy modes.
- The Case Detail page shows the live multi-agent trace, findings, recommendation, and human decision controls.
- All decisions, overrides, and auto-actions are visible in the Audit Log.
- Unit, integration, and e2e test suites pass.
