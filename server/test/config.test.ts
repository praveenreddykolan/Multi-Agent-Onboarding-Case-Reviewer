import { describe, expect, it } from 'vitest';
import { ConfigError, REPO_ROOT, loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('uses safe defaults when nothing is set', () => {
    const c = loadConfig({});
    expect(c).toMatchObject({
      port: 4000,
      seedOnStart: true,
      enableDevRoutes: true,
      supervisor: { defaultMode: 'ALWAYS_HUMAN', maxRetries: 2, agentTimeoutMs: 10_000 },
      llm: { provider: 'mock', errorRate: 0, forceFail: [] },
    });
    expect(c.dbPath).toBe(`${REPO_ROOT}data/app.db`);
  });

  it('reads and converts values, treating empty ones as unset', () => {
    const c = loadConfig({
      PORT: '5000',
      DB_PATH: ':memory:',
      SEED_ON_START: 'false',
      MAX_RETRIES: '1',
      DEFAULT_AUTONOMY_MODE: 'EXCEPTIONS_ONLY',
      MOCK_LLM_ERROR_RATE: '',
      MOCK_LLM_FORCE_FAIL: 'case-a:identity, case-b',
    });
    expect(c).toMatchObject({ port: 5000, dbPath: ':memory:', seedOnStart: false });
    expect(c.supervisor).toMatchObject({ maxRetries: 1, defaultMode: 'EXCEPTIONS_ONLY' });
    expect(c.llm.forceFail).toEqual([
      { caseId: 'case-a', agentId: 'identity' },
      { caseId: 'case-b', agentId: null },
    ]);
  });

  it('turns dev routes off in production unless asked', () => {
    expect(loadConfig({ NODE_ENV: 'production' }).enableDevRoutes).toBe(false);
    expect(loadConfig({ NODE_ENV: 'production', ENABLE_DEV_ROUTES: 'true' }).enableDevRoutes).toBe(true);
  });

  it('lists every invalid value', () => {
    try {
      loadConfig({
        PORT: 'abc',
        MAX_RETRIES: '9',
        DEFAULT_AUTONOMY_MODE: 'AUTO',
        MOCK_LLM_FORCE_FAIL: 'case-a:wizard',
        MOCK_LLM_MIN_LATENCY_MS: '500',
        MOCK_LLM_MAX_LATENCY_MS: '100',
      });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const msg = (err as Error).message;
      for (const key of ['PORT', 'MAX_RETRIES', 'DEFAULT_AUTONOMY_MODE', 'MOCK_LLM_FORCE_FAIL']) {
        expect(msg).toContain(key);
      }
    }
  });
});
