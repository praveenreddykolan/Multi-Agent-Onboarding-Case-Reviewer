import type { LLMConfig } from '../config.js';
import type { LLMProvider } from './LLMProvider.js';
import { MockLLM } from './MockLLM.js';

export * from './LLMProvider.js';
export { MockLLM, type MockLLMOptions } from './MockLLM.js';

/**
 * Builds the LLM provider from validated config (see `loadConfig`). Only
 * `mock` exists in v1; a real provider would be added here behind the same
 * interface.
 */
export function createLLMProvider(config: LLMConfig): LLMProvider {
  switch (config.provider) {
    case 'mock':
      return new MockLLM({
        minLatencyMs: config.minLatencyMs,
        maxLatencyMs: config.maxLatencyMs,
        errorRate: config.errorRate,
        forceFail: config.forceFail,
      });
  }
}
