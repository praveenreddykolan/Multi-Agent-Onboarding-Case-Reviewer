# Multi-Agent Onboarding Case Reviewer

A web app that reviews business onboarding cases (KYB) with a team of AI agents. **The agents only recommend. They never act.**

- Three specialist agents (**document**, **identity**, **risk**) inspect each case in parallel.
- A fourth agent (**recommendation**) reads only their results and recommends *Approve*, *Reject*, *Request info* or *Escalate*.
- A rule-based **supervisor** runs the agents, retries failures, and routes the recommendation according to the **autonomy mode**. It also saves a full trace of every step.
- A person makes the final call wherever a decision is not routine.

It runs locally with **no API keys**. A deterministic mock LLM stands in for a real model behind a provider interface.

**Stack:** React 19 + Vite · Express 5 · SQLite (better-sqlite3) · zod 4 · TypeScript throughout · Vitest.

---

## Contents

1. [Quick start](#quick-start)
2. [Architecture](#architecture)
3. [Agents](#agents)
4. [Workflow](#workflow)
5. [Autonomy modes](#autonomy-modes)
6. [API](#api)
7. [Configuration](#configuration)
8. [Testing](#testing)
9. [Assumptions](#assumptions)
10. [Limitations](#limitations)
11. [Security](#security)
12. [Path to production](#path-to-production)
13. [Autonomy plan](#autonomy-plan)
14. [AI tools used](#ai-tools-used)

---

## Quick start

Requires **Node.js 20.12 or later** (for `process.loadEnvFile`) and npm 10.

```bash
npm install
cp .env.example .env      # optional; every setting has a default
npm run db:reset          # create data/app.db with the 5 sample cases
npm run dev               # API on http://localhost:4000, UI on http://localhost:5173
```

Open http://localhost:5173 and pick a case. Choose a mode, press **Run review**, and watch the agents work. If the case is referred, approve or reject it.

| Command | What it does |
|---|---|
| `npm run dev` | Rebuilds `shared/` on change, runs the API with reload, and runs the Vite dev server |
| `npm test` | All test suites (shared, server, client) |
| `npm run typecheck` | Type-checks every package |
| `npm run build` | Production build of every package |
| `npm start -w server` | Runs the built API (`server/dist`) |
| `npm run db:seed` / `npm run db:reset` | Adds the missing sample cases / wipes all data and re-seeds |
| `npm run demo -w server -- <scenario> [--flaky]` | Runs one case through both modes in memory and prints the trace |

### Sample cases

On an empty database the server seeds five cases. Document dates are relative to the seed date, so the clean case stays clean.

| Case | What the agents find | In `EXCEPTIONS_ONLY` mode |
|---|---|---|
| `case-clean` | Nothing | APPROVE → applied by rule → **Decided** |
| `case-missing-docs` | No proof of address; no bank statement despite high volume | REQUEST_INFO → applied by rule → **Needs info** |
| `case-name-mismatch` | Certificate names a different company | ESCALATE → **Waiting for reviewer** |
| `case-high-risk` | Registered in a high-risk country; crypto industry | ESCALATE → **Waiting for reviewer** |
| `case-agent-failure` | Identity agent fails all 3 attempts* | ESCALATE (agent error) → **Waiting for reviewer** |

\* The case data is normal. The failure comes from `MOCK_LLM_FORCE_FAIL=case-agent-failure:identity` in `.env.example`. Remove that line and the case passes.

In `ALWAYS_HUMAN` mode, every case ends up **Waiting for reviewer**.

---

## Architecture

```mermaid
flowchart TB
  subgraph Browser["Browser · client/ (React 19 + Vite)"]
    UI["Case list · Case detail<br/>Timeline · Trace · Recommendation<br/>Approve / Reject / Request info"]
  end

  subgraph Server["server/ (Express 5)"]
    Routes["routes/<br/>zod validation · error handler"]
    Service["CaseService<br/>create · edit · human decision"]
    Sup["Supervisor · rules, not AI<br/>parallel dispatch · retries · timeouts"]
    Routing["routingPolicy<br/>APPLY or REFER_TO_HUMAN"]
    Trace["TraceWriter<br/>save, then broadcast"]
    subgraph Agents["AI agents · recommend only, no DB access"]
      Doc["Document agent"]
      Id["Identity agent"]
      Risk["Risk agent"]
      Rec["Recommendation agent<br/>reads agent outputs only"]
    end
    LLM["LLMProvider → MockLLM<br/>deterministic, no API key"]
    Store["SqliteReviewStore"]
  end

  DB[("SQLite · data/app.db<br/>cases · runs · agent_results<br/>run_events · human_actions")]
  Shared["shared/<br/>zod schemas + TS types"]

  UI -- "REST /api, polls while running" --> Routes
  Routes --> Service
  Routes -- "start review" --> Sup
  Sup -- "in parallel, up to 3 attempts" --> Doc & Id & Risk
  Sup -- "3 results only" --> Rec
  Sup --> Routing
  Doc & Id & Risk & Rec -. "summary / rationale text" .-> LLM
  Sup -- "only writer of case status" --> Store
  Sup --> Trace --> Store
  Service --> Store
  Store --> DB
  Shared -. "same types + validation" .- UI
  Shared -. "same types + validation" .- Routes

  classDef ai fill:#efe9fb,stroke:#6941c6,color:#1c2230
  classDef rules fill:#e5f4eb,stroke:#1d7a46,color:#1c2230
  classDef store fill:#e5effa,stroke:#1f5fa8,color:#1c2230
  class Doc,Id,Risk,Rec,LLM ai
  class Sup,Routing,Trace rules
  class DB,Store store
```

<sub>Purple: AI (reports and recommends only). Green: rule-based supervisor code, the only part that changes a case. Blue: storage. Image versions for slides: [`docs/diagrams/`](docs/diagrams/).</sub>

Main design choices:

- **One source of truth for data shapes.** Every type in `shared/` is inferred from a zod schema. The server validates requests, agent outputs and database reads against these schemas, and the client uses the same types.
- **Rules decide, the LLM explains.** The agents' findings and every decision come from deterministic rule checks. The LLM only writes the narrative text. Results are therefore reproducible and testable, and a broken or misbehaving model cannot change an outcome.
- **Separation of power.** Only the supervisor can change a case. The agents have no access to the database. The trace schema refuses any event in which an AI agent changes or routes a case.
- **Save first, then show.** Each trace event is written to SQLite before it is broadcast, so the saved trace is never behind what a viewer saw.

### Repository layout

```
shared/src/     case.ts · agent.ts · recommendation.ts · run.ts · api.ts · common.ts
server/src/
  agents/       documentAgent · identityAgent · riskAgent · recommendationAgent
                defineSpecialist (shared wrapper) · referenceData · util (name matching, dates)
  llm/          LLMProvider · MockLLM · templates · random (seeded PRNG)
  orchestration/ supervisor · routingPolicy · trace
  db/           connection · migrations · reviewStore · seed · cli
  routes/       cases · runs · dev
  services/     caseService
  http/         validate · errors · errorHandler
server/test/    agents · recommendationAgent · mockLLM · supervisor · supervisor.scenarios
                routingPolicy · api · config
server/scripts/ demo-review.ts
client/src/     pages/ · components/ · api/ · lib/ (timeline builder + tests)
docs/planning/Plan.md   original plan, kept up to date with what was built
```

### Data model (SQLite)

| Table | Contents |
|---|---|
| `cases` | The full case as JSON, plus `status` and `applicant_name` columns for filtering |
| `runs` | One row per review: mode, status, recommendation JSON, routing JSON, resulting case status |
| `agent_results` | **Every attempt** of every specialist, failed ones included |
| `run_events` | The trace: `(run_id, seq)`, event type, actor, payload |
| `human_actions` | Decisions by people: reviewer, action, comment, the run they acted on |

Migrations live in `server/src/db/migrations.ts` and run at startup.

---

## Agents

Each specialist turns its rule checks into **findings** (`code`, `severity`, `message`, `evidence`, `hardStop`), a **status** and a **confidence**, then asks the LLM for a summary.
- **Status:** `FAIL` on any hard stop or high/critical finding, `WARN` on low/medium findings, otherwise `PASS`.
- **Errors:** any exception, including an LLM failure or a timeout, becomes an `ERROR` result instead of being thrown.
- **Finding codes:** each agent may only emit its own codes, and the schema enforces this.

### Document agent
- Required documents are present: certificate of incorporation, proof of address and ID document. A bank statement is also required above 100k/month → `DOC_MISSING`.
- No document has expired → `DOC_EXPIRED`. Proof of address and bank statements are at most 90 days old → `DOC_STALE`.
- The required fields could be read from each document → `DOC_FIELD_MISSING`.
- The documents match the application: company name (fuzzy), registration number and postal code → `NAME_MISMATCH`, `REGISTRATION_MISMATCH`, `ADDRESS_MISMATCH`.

### Identity agent
- Screens the company and every owner against a **fictional** watchlist using Jaro-Winkler similarity. A score of ≥ 0.92 is a match: a sanctions match is `SANCTION_HIT` (critical, hard stop) and a PEP match is `PEP_MATCH` (high).
- **Near-miss** (0.85–0.92): no finding, but confidence drops below the auto-approve threshold, so a person always looks.
- Ownership: owners must be declared, total ≤ 100% (`OWNERSHIP_INVALID`), and someone must hold ≥ 25% (`NO_CONTROLLING_OWNER`). Each owner's date of birth must be plausible and their age at least 18 (`OWNER_DATA_INVALID`).
- The holder of the ID document must be a declared owner (`ID_NAME_MISMATCH`).

### Risk agent
Produces the inherent **risk score (0–100)**. It starts at 10 and adds points:

| Factor | Points | Finding |
|---|---|---|
| Company registered in a high-risk country (KP, IR, MM) | +40 | `HIGH_RISK_COUNTRY` (high) |
| Owner is a national of a high-risk country | +20 each | `HIGH_RISK_COUNTRY` (high) |
| Medium / high-risk industry | +10 / +25 | `HIGH_RISK_INDUSTRY` |
| Prohibited industry (arms) | +50 | `PROHIBITED_INDUSTRY` (critical, hard stop) |
| Company younger than 6 months | +15 | `COMPANY_TOO_NEW` |
| Younger than 24 months with volume above 250k | +15 | `VOLUME_ABOVE_LIMIT` |

### Recommendation agent (reads agent outputs only)
Its input type has no case field, so the compiler stops it from seeing the case. It works only from the specialists' results.
- **Overall risk:** the risk agent's score plus points for document and identity findings (low +2, medium +5, high +15, critical +30).
- **Confidence:** the lowest specialist confidence, or 0 if any agent errored.
- **Decision matrix** (first match wins; thresholds can be configured):

| # | Condition | Rule | Recommendation |
|---|---|---|---|
| 1 | Any hard-stop finding | `HARD_STOP` | REJECT |
| 2 | Any agent ended in `ERROR` | `AGENT_ERROR` | ESCALATE |
| 3 | A high/critical finding the applicant cannot fix | `HIGH_SEVERITY` | ESCALATE |
| 4 | Overall risk ≥ 70 | `HIGH_RISK` | ESCALATE |
| 5 | Missing, expired or stale document, or unreadable field | `MISSING_INFO` | REQUEST_INFO |
| 6 | Risk < 30, only info/low findings, every confidence ≥ 0.85 | `LOW_RISK` | APPROVE |
| 7 | Otherwise | `DEFAULT_ESCALATE` | ESCALATE |

The LLM writes the rationale. If that call fails, a plain fallback text is used (`rationaleSource: 'fallback'`); the decision is unaffected.

### Mock LLM
- **Interface:** `LLMProvider.complete({ task, seed }, { signal, onToken })`. Tasks are structured (`summarize_findings`, `explain_recommendation`) rather than free-text prompts.
- **Deterministic:** the seed is `caseId|runId|agent|attempt`, so the same input always gives the same text, latency and failures. A retry gets a new seed.
- **Simulated behaviour:** configurable latency (300–1500 ms), streaming in chunks, cancellation via `AbortSignal`, a random failure rate, and forced failures for named cases or agents.

---

## Workflow

### Case lifecycle

```
SUBMITTED ──review──▶ IN_REVIEW ──┬──▶ AWAITING_HUMAN ──person──▶ DECIDED (approved / rejected)
    ▲                             │          │                └──▶ NEEDS_INFO
    │                             │          └──review again──▶ IN_REVIEW
    │                             ├──rule (EXCEPTIONS_ONLY)──▶ DECIDED (approved only)
    │                             └──rule (EXCEPTIONS_ONLY)──▶ NEEDS_INFO
    └────────────── edit (PATCH) ◀──── NEEDS_INFO / AWAITING_HUMAN
```

### One review run

```mermaid
sequenceDiagram
  autonumber
  actor R as Reviewer
  participant UI as React UI
  participant API as Express API
  participant S as Supervisor (rules)
  participant A as Document · Identity · Risk (AI)
  participant Rec as Recommendation (AI)
  participant DB as SQLite

  R->>UI: Run review (mode)
  UI->>API: POST /api/cases/:id/reviews
  API->>S: start(caseId, mode)
  S->>DB: create run · case → IN_REVIEW · trace
  API-->>UI: 202 Accepted (runId)
  par three agents in parallel
    S->>A: run(case), 10 s timeout per attempt
    A-->>S: AgentResult, or ERROR → retry (max 2)
  end
  S->>DB: save every attempt + trace events
  S->>Rec: run(the 3 results only)
  Rec-->>S: recommendation + rationale
  S->>S: routeRecommendation(recommendation, mode)
  alt EXCEPTIONS_ONLY and routine (clean approve / request info)
    S->>DB: apply by rule → DECIDED or NEEDS_INFO
  else ALWAYS_HUMAN, or any exception
    S->>DB: case → AWAITING_HUMAN
  end
  loop every 600 ms while running
    UI->>API: GET /api/runs/:runId and /trace
  end
  R->>UI: Approve / Reject / Request info
  UI->>API: POST /api/cases/:id/decision
  API->>DB: case DECIDED by human reviewer
```

- **Before starting:** the case must exist (else 404) and be `SUBMITTED` or `AWAITING_HUMAN` (else 409). The move to `IN_REVIEW` happens before the API replies, so a second review of the same case is refused.
- **Each agent attempt** has a 10 s timeout. A failed attempt is retried up to 2 times (after 250 ms, then 500 ms), and every attempt is saved.
- **Agent keeps failing:** after all retries the recommendation is `AGENT_ERROR`, so the case is **referred to a person** in both modes.
- **Review itself breaks:** the run is marked `FAILED` and the case still goes to `AWAITING_HUMAN`.
- **Server restart mid-review:** on startup, any review still marked running is marked `FAILED` and its case is referred to a person, so nothing stays stuck "in review".

### The trace

Every event records `seq`, `type`, `actor` (`supervisor`, `document`, `identity`, `risk` or `recommendation`), `payload` and `createdAt`. Event types:

| Area | Events |
|---|---|
| Run | `run.started`, `supervisor.plan`, `run.completed`, `run.failed` |
| Case | `case.updated` |
| Agents | `agent.started`, `agent.completed`, `agent.failed`, `agent.retrying`, `agent.gave_up` |
| Recommendation and routing | `recommendation.started`, `recommendation.completed`, `routing.decided` |

The UI shows the trace as a table, and the timeline is built from it.

---

## Autonomy modes

**Principle: the AI only recommends and never acts.** The only code that changes a case is the supervisor, which is plain, testable rules.

| | `ALWAYS_HUMAN` (default) | `EXCEPTIONS_ONLY` |
|---|---|---|
| Clean APPROVE | Waits for a person | Applied by rule (`decidedBy: supervisor`) |
| REQUEST_INFO | Waits for a person | Applied by rule → `NEEDS_INFO` |
| REJECT / ESCALATE | Waits for a person | Waits for a person |
| Agent failed after retries | Waits for a person | Waits for a person |
| Confidence < 0.85, or APPROVE with risk ≥ 30 | Waits for a person | Waits for a person |

- **Choosing the mode:** the run request, then the case's `autonomyModeOverride`, then `DEFAULT_AUTONOMY_MODE`.
- **Rules can never reject.** The case schema refuses `decidedBy: supervisor` together with `REJECTED`.
- **Guardrails are re-checked.** The routing step repeats the hard-stop, failed-agent, confidence and risk checks itself instead of trusting the AI's recommendation.
- **Audit:** every check, passed or not, is saved with the run, and the UI shows it.

---

## API

Every request body, query string and path parameter is validated with zod (`shared/src/api.ts`). Bodies refuse unknown fields. Errors always look like this:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Invalid request body",
             "details": [{ "path": "country", "message": "Expected a 2-letter ISO country code (upper case)" }] } }
```

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness |
| GET | `/api/cases?status=&q=&limit=&offset=` | List cases with each one's latest recommendation |
| POST | `/api/cases` | Create a case → 201, `SUBMITTED` |
| GET | `/api/cases/:id` | Case, runs (newest first) and human decisions |
| PATCH | `/api/cases/:id` | Edit only the given fields; any edit sends the case back to `SUBMITTED` |
| POST | `/api/cases/:id/reviews` | Start a review `{ mode? }` → 202 with links; `?wait=true` returns the finished run |
| GET | `/api/cases/:id/runs` | A case's runs |
| POST | `/api/cases/:id/decision` | `{ action: APPROVE\|REJECT\|REQUEST_INFO, reviewer, comment }`; only for `AWAITING_HUMAN`; rejecting needs a comment |
| GET | `/api/runs/:runId` | A run plus every agent attempt |
| GET | `/api/runs/:runId/trace` | The saved trace, in order |
| POST | `/api/dev/reset` | Wipe and re-seed (dev only) |

Status codes: 400 for validation errors and bad JSON, 404 when something doesn't exist, 409 when the case is in the wrong state, 413 for bodies over 1 MB, and 500 for anything else (logged, with no internal details returned).

```bash
curl -X POST 'localhost:4000/api/cases/case-clean/reviews?wait=true' \
  -H 'content-type: application/json' -d '{"mode":"EXCEPTIONS_ONLY"}'
```

---

## Configuration

Settings come from environment variables, or from a `.env` file in the repository root. The server validates them with zod at startup and stops with a list of problems if any is invalid. See [`.env.example`](.env.example) for every option. The main ones:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 4000 | API port |
| `DB_PATH` | `data/app.db` | SQLite file (relative to the repository root), or `:memory:` |
| `SEED_ON_START` | true | Seed the sample cases when the database is empty |
| `ENABLE_DEV_ROUTES` | on, except in production | Enables `POST /api/dev/reset` |
| `DEFAULT_AUTONOMY_MODE` | `ALWAYS_HUMAN` | Mode used when neither the request nor the case sets one |
| `MAX_RETRIES` / `AGENT_TIMEOUT_MS` / `RETRY_BACKOFF_MS` | 2 / 10000 / 250 | Supervisor retry settings |
| `MOCK_LLM_ERROR_RATE` | 0 | Random LLM failures (try 0.3 to watch retries) |
| `MOCK_LLM_FORCE_FAIL` | — | `caseId[:agent]`, comma-separated; those calls always fail |

---

## Testing

```bash
npm test        # 154 tests: shared 25 · server 124 · client 5
```

| Suite | Covers |
|---|---|
| `shared/test/schemas.test.ts` | Schema rules: date formats, decided/outcome consistency, the supervisor can't reject, each agent's finding codes, rule ↔ recommendation |
| `server/test/agents.test.ts` | 21 scenarios that together produce every finding code; templates fully filled; deterministic output |
| `server/test/recommendationAgent.test.ts` | Decision matrix, risk bumps, custom policy, works without the case |
| `server/test/mockLLM.test.ts` | Determinism, latency, streaming, cancellation, injected and forced failures |
| `server/test/supervisor.test.ts` | Parallelism (proved with a barrier), retries, timeouts, an agent that ignores cancellation, trace, guards |
| `server/test/supervisor.scenarios.test.ts` | Clean case approved; failing agent → referral; `ALWAYS_HUMAN` never completes a case, for all 5 sample cases |
| `server/test/routingPolicy.test.ts` | Truth table for both modes |
| `server/test/api.test.ts` | Every route through HTTP (supertest): validation errors, 404/409, seed outcomes, decisions, restart recovery |
| `server/test/config.test.ts` | Environment parsing, defaults and error reporting |
| `client/src/lib/timeline.test.ts` | Building the timeline from partial and complete traces |

The supervisor scenario tests were checked by breaking the code on purpose:
- Making `ALWAYS_HUMAN` apply outcomes failed 4 tests.
- Turning off retries failed 2.
- Removing the failed-agent routing check failed 1. That one is expected: the recommendation agent already escalates failed agents, so the routing check is a second safeguard.

---

## Assumptions

- **Domain:** onboarding means **business customers (KYB)**: a company with registration details, beneficial owners and documents.
- **Supervisor is not AI.** "The AI only recommends" is read as: AI agents produce findings and recommendations, and the deterministic rule-based supervisor is allowed to apply *routine* outcomes in `EXCEPTIONS_ONLY` mode.
- **Routine outcomes** means approval of a clean, low-risk case, or a request for more information. Rejection always needs a person.
- **"Retry max 2"** means 2 retries after the first attempt, so 3 attempts in total. Set `MAX_RETRIES=1` for 2 attempts.
- **Default mode** is `ALWAYS_HUMAN`, the safer choice.
- **Fixable document problems** (missing, expired, stale, unreadable) lead to *request info*, not escalation.
- **Names close to a watchlist entry** escalate instead of passing.
- **Edits re-open review:** editing a case invalidates earlier recommendations, so the case returns to `SUBMITTED`.
- **Document contents** are provided as already-extracted fields. There is no OCR.
- **All reference data is fictional or illustrative:** the watchlist, risk lists and thresholds. The high-risk countries are the FATF "call for action" list, used only as an example.

---

## Limitations

- **No real AI.** The mock LLM fills templates; its "reasoning" is canned text built from the findings.
- **Reference data is in code** (`agents/referenceData.ts`), not in the database or editable in the UI. The watchlist has 4 fictional names.
- **Name matching** is Jaro-Winkler on normalised names only. There is no handling of transliteration, aliases, dates of birth or nationality in screening.
- **No document upload or OCR**; documents are metadata plus extracted fields.
- **UI gaps:**
  - No form to create or edit cases. `NEEDS_INFO` cases are updated through `PATCH /api/cases/:id`.
  - No settings page.
  - Live progress comes from polling, not server-sent events.
- **No reversal** of an outcome applied by rule, and no step-by-step pause between agent stages.
- **Single process.** Reviews run inside the API process. The "one review per case at a time" guard relies on a single Node process and is not safe across several server instances.
- **Data storage:**
  - Cases are stored as JSON documents, so cross-case queries beyond status and name are limited.
  - Human decisions are stored separately from the run trace, not as trace events.
- **No authentication.** The reviewer's name is typed in, not verified.
- Dates are compared in UTC.

---

## Security

**What is in place**
- **Input validation:** every request body, query and path parameter is checked with zod, unknown body fields are refused, path ids are restricted to `[\w-]`, and bodies are capped at 1 MB.
- **SQL:** only parameterised SQL statements; `LIKE` wildcards in search are escaped.
- **Error responses:** errors never include stack traces or internals; unexpected errors are logged on the server only.
- **CORS** is limited to `CORS_ORIGIN`.
- **No secrets are needed.** `.env` and the database files are git-ignored.
- **Dev routes** (wipe and re-seed) are off in production unless explicitly enabled.
- **AI cannot act:** agents have no database access, the trace schema refuses case changes by AI actors, the case schema refuses rejection by rule, and routing re-checks guardrails instead of trusting AI output.
- **No real personal data:** the sample cases are fictional.

**What is missing (must be fixed before real use)**
- **Authentication and authorisation:** no login, roles, or proof of who the reviewer is.
- **Hardening:** no rate limiting and no security headers (e.g. `helmet`).
- **Audit integrity:** the trace and decisions are not tamper-evident.
- **Personal data protection:** no encryption at rest, retention policy or access logging.
- **Prompt injection:** with a real LLM, document fields would flow into prompts. The current design limits the damage, because the LLM only writes explanations and never decides. Prompts would still need clear data delimiting and output checks.

---

## Path to production

| Area | Change |
|---|---|
| **Identity & access** | SSO (OIDC) with roles such as reviewer, senior reviewer and admin; the reviewer comes from the session, not the request body; a second approver ("four eyes") for rejections and high-risk approvals |
| **Database** | PostgreSQL with proper tables for owners, documents and findings; migrations in CI; backups; data retention rules |
| **Running reviews** | A job queue (e.g. BullMQ or pg-boss) with workers; a database-level lock per case (conditional `UPDATE … WHERE status IN (…)`) instead of the in-process check; idempotent retries |
| **Real LLM** | A real provider behind `LLMProvider`, with timeouts, cost and token limits, removal of personal data from prompts, response validation, and the existing fallback text |
| **Real data** | A licensed sanctions/PEP screening provider, company registry lookups, document OCR, and reference data in the database with an admin UI |
| **Live UI** | A server-sent events stream of the trace in place of polling |
| **Observability** | Structured logs with run and case ids, metrics (review duration, retry and failure rates, how often reviewers overturn the AI), tracing, alerts |
| **Hardening** | `helmet`, rate limits, request ids, secrets from a vault, security scanning of dependencies |
| **Delivery** | Containers, environment-specific config, health and readiness checks, gradual rollout |

---

## Autonomy plan

How to give the system more autonomy only as it earns trust, while keeping the AI in a recommend-only role:

1. **Shadow mode (now):** run everything in `ALWAYS_HUMAN`. Record the AI's recommendation next to each reviewer's decision.
2. **Measure:** track how often reviewers agree with the AI for each decision rule. Track overturned approvals especially closely, as well as how often each agent fails and which cases get escalated.
3. **Narrow auto-apply:** turn on `EXCEPTIONS_ONLY` for low-risk segments where agreement stays very high over a meaningful sample. Start with REQUEST_INFO (low harm, easy to undo), then clean approvals.
4. **Controls before expanding:**
   - Undo window: a rule-applied decision can be reversed within a set time.
   - Daily caps on automatic approvals.
   - Random sampling of auto-applied cases for human review.
   - A one-click kill switch back to `ALWAYS_HUMAN`.
5. **Tune thresholds with evidence:** confidence and risk thresholds change only through reviewed configuration changes, each recorded in the trace.
6. **Hard limits that never move:**
   - No automatic rejections.
   - Hard stops always go to a person.
   - A failed agent always goes to a person.
   - The AI never writes to a case.

---

## AI tools used

- **Building the app:** this codebase was written with **Claude Code** (Anthropic's Claude, model Opus 5.5), working in the developer's editor under the developer's direction.
  - **The developer** set the requirements: stack, agent lineup, autonomy modes, retry policy, sample cases. The developer also chose the interpretation of "AI only recommends".
  - **Claude Code** wrote the plan, code, tests and documentation, and ran the test suites and a browser check of the UI.
  - Two bugs were caught by tests during development: a sanctions near-miss that could have been auto-approved, and a partial update that could have wiped a case's owners and documents. Both were fixed before release.
- **At runtime:** **no AI service is used.** The "LLM" is the deterministic mock in `server/src/llm/MockLLM.ts`. No API keys, network calls or model output are involved, and every decision comes from the rule checks.
