/**
 * npm run db:seed   -w server   adds the sample cases that are missing
 * npm run db:reset  -w server   deletes all data, then adds the sample cases
 */
import { loadConfig, loadEnvFile } from '../config.js';
import { SqliteReviewStore, openDatabase } from './index.js';
import { sampleCases, seedSampleCases } from './seed.js';

const command = process.argv[2];
if (command !== 'seed' && command !== 'reset') {
  console.error('Usage: tsx src/db/cli.ts <seed|reset>');
  process.exit(1);
}

loadEnvFile();
const config = loadConfig();
const db = openDatabase(config.dbPath);
const now = new Date();
const result = seedSampleCases(new SqliteReviewStore(db), now, { reset: command === 'reset' });
db.close();

console.log(`Database: ${config.dbPath}`);
if (command === 'reset') console.log('All data deleted.');
const expectations = new Map(sampleCases(now).map((s) => [s.id, s.expect]));
for (const id of result.inserted) console.log(`  + ${id.padEnd(20)} ${expectations.get(id)}`);
for (const id of result.skipped) console.log(`  = ${id.padEnd(20)} already there`);
