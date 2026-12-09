/**
 * Runs one sample case through the supervisor in both modes and prints the
 * saved trace. Uses an in-memory database, so nothing is written to disk.
 *
 *   npm run demo -w server                 # clean case
 *   npm run demo -w server -- sanction     # other scenarios: see SCENARIOS
 *   npm run demo -w server -- clean --flaky   # inject LLM failures to show retries
 */
import { SqliteReviewStore, openDatabase } from '../src/db/index.js';
import { MockLLM } from '../src/llm/index.js';
import { Supervisor } from '../src/orchestration/index.js';
import { NOW, docs, makeCase, owner } from '../test/fixtures.js';

const SCENARIOS = {
  clean: {},
  'missing-doc': { documents: [docs.cert(), docs.id()] },
  sanction: { beneficialOwners: [owner('Jane Doe', 60), owner('Viktor Kranz', 40)] },
  pep: { beneficialOwners: [owner('Jane Doe', 60), owner('Helena Marsh', 40)] },
  crypto: { industry: 'CRYPTO' as const },
};
type Name = keyof typeof SCENARIOS;

const name = (process.argv[2] ?? 'clean') as Name;
if (!(name in SCENARIOS)) {
  console.error(`Unknown scenario "${name}". Try: ${Object.keys(SCENARIOS).join(', ')}`);
  process.exit(1);
}
// --flaky: about a third of LLM calls fail, to show retries.
const flakyRate = process.argv.includes('--flaky') ? 0.35 : 0;

for (const mode of ['ALWAYS_HUMAN', 'EXCEPTIONS_ONLY'] as const) {
  const store = new SqliteReviewStore(openDatabase(':memory:'));
  store.insertCase(makeCase({ status: 'SUBMITTED', ...SCENARIOS[name] }));
  const supervisor = new Supervisor({
    store,
    llm: new MockLLM({ minLatencyMs: 50, maxLatencyMs: 200, errorRate: flakyRate }),
    // Agents judge document dates against the fixtures' fixed "today".
    clock: () => NOW,
    config: { retryBackoffMs: 50 },
  });

  const run = await supervisor.review('case_1', { mode });
  console.log(`\n=== ${name} / ${mode} ===`);
  for (const e of store.getTrace(run.id)) {
    const p = e.payload as Record<string, unknown>;
    const detail =
      e.type === 'agent.completed' ? `${p.status} conf=${p.confidence}${p.riskScore !== null ? ` risk=${p.riskScore}` : ''}`
      : e.type === 'agent.failed' ? `attempt ${p.attempt}: ${p.error}`
      : e.type === 'agent.retrying' ? `${p.agentId} -> attempt ${p.nextAttempt}`
      : e.type === 'recommendation.completed' ? `${p.recommendation} (${p.decisionRule}) risk=${p.riskScore}`
      : e.type === 'routing.decided' ? `${p.action}${(p.reasons as string[]).length ? ': ' + (p.reasons as string[]).join('; ') : ''}`
      : e.type === 'case.updated' ? `${p.from} -> ${p.to}${p.decidedBy ? ` (by ${p.decidedBy})` : ''}`
      : '';
    console.log(`${String(e.seq).padStart(2)}  ${e.actor.padEnd(14)} ${e.type.padEnd(24)} ${detail}`);
  }
  console.log(`case is now: ${store.getCase('case_1')?.status}`);
}
