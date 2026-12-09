import { documentAgent } from './documentAgent.js';
import { identityAgent } from './identityAgent.js';
import { riskAgent } from './riskAgent.js';
import type { SpecialistAgent } from './types.js';

export * from './types.js';
export { DEFAULT_REFERENCE_DATA, type ReferenceData } from './referenceData.js';
export { documentAgent } from './documentAgent.js';
export { identityAgent } from './identityAgent.js';
export { riskAgent } from './riskAgent.js';
export {
  recommendationAgent,
  DEFAULT_RECOMMENDATION_POLICY,
  REQUEST_INFO_CODES,
} from './recommendationAgent.js';

/** The agents that inspect the case. They are independent and can run in parallel. */
export const SPECIALIST_AGENTS: readonly SpecialistAgent[] = [documentAgent, identityAgent, riskAgent];
