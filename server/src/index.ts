import { createApp } from './app.js';
import { ConfigError, loadConfig, loadEnvFile } from './config.js';
import { SqliteReviewStore, openDatabase, seedSampleCases } from './db/index.js';
import { createLLMProvider } from './llm/index.js';
import { Supervisor } from './orchestration/index.js';

function main() {
  loadEnvFile();
  const config = loadConfig();

  const db = openDatabase(config.dbPath);
  const store = new SqliteReviewStore(db);

  const recovered = store.recoverInterruptedRuns(new Date());
  if (recovered.length) console.log(`Marked ${recovered.length} interrupted review(s) as failed and referred their cases.`);

  if (config.seedOnStart && store.countCases() === 0) {
    const { inserted } = seedSampleCases(store, new Date());
    console.log(`Seeded ${inserted.length} sample cases.`);
  }

  const supervisor = new Supervisor({
    store,
    llm: createLLMProvider(config.llm),
    config: config.supervisor,
  });

  const app = createApp({
    store,
    supervisor,
    corsOrigin: config.corsOrigin,
    enableDevRoutes: config.enableDevRoutes,
  });
  const server = app.listen(config.port, () => {
    console.log(`Server listening on http://localhost:${config.port} (db: ${config.dbPath})`);
  });

  const shutdown = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

try {
  main();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}
