import { AgentId, AutonomyMode } from '@app/shared';
import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** Repository root, whether running from src/ or dist/. */
export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** Loads `<repo>/.env` if present. Variables already set in the environment win. */
export function loadEnvFile(path = resolve(REPO_ROOT, '.env')): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

const int = (min: number, max = Number.MAX_SAFE_INTEGER) => z.coerce.number().int().min(min).max(max);
const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

/** `case-a:identity,case-b` -> every call for case-a's identity agent fails; every call for case-b fails. */
const ForceFailList = z
  .string()
  .default('')
  .transform((raw, ctx) => {
    const rules: { caseId: string; agentId: AgentId | null }[] = [];
    for (const item of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
      const [caseId, agent, extra] = item.split(':');
      const parsedAgent = agent === undefined ? null : AgentId.safeParse(agent);
      if (!caseId || extra !== undefined || (parsedAgent && !parsedAgent.success)) {
        ctx.addIssue({
          code: 'custom',
          message: `"${item}" must be <caseId> or <caseId>:<agent> (agent: ${AgentId.options.join(', ')})`,
        });
        return z.NEVER;
      }
      rules.push({ caseId, agentId: parsedAgent?.success ? parsedAgent.data : null });
    }
    return rules;
  });

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: int(1, 65_535).default(4000),
    DB_PATH: z.string().default('data/app.db'),
    SEED_ON_START: bool.default(true),
    ENABLE_DEV_ROUTES: bool.optional(),
    CORS_ORIGIN: z.string().default('http://localhost:5173'),

    DEFAULT_AUTONOMY_MODE: AutonomyMode.default('ALWAYS_HUMAN'),
    MAX_RETRIES: int(0, 5).default(2),
    AGENT_TIMEOUT_MS: int(100, 120_000).default(10_000),
    RETRY_BACKOFF_MS: int(0, 10_000).default(250),

    LLM_PROVIDER: z.literal('mock').default('mock'),
    MOCK_LLM_MIN_LATENCY_MS: int(0, 60_000).default(300),
    MOCK_LLM_MAX_LATENCY_MS: int(0, 60_000).default(1500),
    MOCK_LLM_ERROR_RATE: z.coerce.number().min(0).max(1).default(0),
    MOCK_LLM_FORCE_FAIL: ForceFailList,
  })
  .refine((e) => e.MOCK_LLM_MAX_LATENCY_MS >= e.MOCK_LLM_MIN_LATENCY_MS, {
    path: ['MOCK_LLM_MAX_LATENCY_MS'],
    message: 'Must be >= MOCK_LLM_MIN_LATENCY_MS',
  });

export type ForceFailRule = { caseId: string; agentId: AgentId | null };

export interface LLMConfig {
  provider: 'mock';
  minLatencyMs: number;
  maxLatencyMs: number;
  errorRate: number;
  forceFail: ForceFailRule[];
}

export interface AppConfig {
  env: 'development' | 'test' | 'production';
  port: number;
  dbPath: string;
  seedOnStart: boolean;
  enableDevRoutes: boolean;
  corsOrigin: string;
  supervisor: {
    defaultMode: AutonomyMode;
    maxRetries: number;
    agentTimeoutMs: number;
    retryBackoffMs: number;
  };
  llm: LLMConfig;
}

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

/** Validates environment variables. Empty values count as unset. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ''));
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.') || 'env'}: ${i.message}`));
  }
  const e = parsed.data;
  return {
    env: e.NODE_ENV,
    port: e.PORT,
    dbPath: e.DB_PATH === ':memory:' || isAbsolute(e.DB_PATH) ? e.DB_PATH : resolve(REPO_ROOT, e.DB_PATH),
    seedOnStart: e.SEED_ON_START,
    enableDevRoutes: e.ENABLE_DEV_ROUTES ?? e.NODE_ENV !== 'production',
    corsOrigin: e.CORS_ORIGIN,
    supervisor: {
      defaultMode: e.DEFAULT_AUTONOMY_MODE,
      maxRetries: e.MAX_RETRIES,
      agentTimeoutMs: e.AGENT_TIMEOUT_MS,
      retryBackoffMs: e.RETRY_BACKOFF_MS,
    },
    llm: {
      provider: e.LLM_PROVIDER,
      minLatencyMs: e.MOCK_LLM_MIN_LATENCY_MS,
      maxLatencyMs: e.MOCK_LLM_MAX_LATENCY_MS,
      errorRate: e.MOCK_LLM_ERROR_RATE,
      forceFail: e.MOCK_LLM_FORCE_FAIL,
    },
  };
}
