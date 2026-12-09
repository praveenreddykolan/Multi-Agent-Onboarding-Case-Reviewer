import { AgentResult, Finding, type OnboardingCase, type SpecialistAgentId } from '@app/shared';
import type { ReferenceData } from './referenceData.js';
import type { RuleOutcome, SpecialistAgent, SpecialistContext } from './types.js';
import { bySeverityDesc, statusFromFindings } from './util.js';

/** e.g. `LLMError[INJECTED_FAILURE]: Mock LLM injected failure`, so callers can tell failure kinds apart. */
function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? `${err.name}[${code}]: ${err.message}` : `${err.name}: ${err.message}`;
}

export type RuleCheck = (c: OnboardingCase, ref: ReferenceData, now: Date) => RuleOutcome;

/**
 * Wraps an agent's rule checks with the shared steps: validate findings, set
 * status, ask the LLM for a summary, time it, and turn any failure into an
 * ERROR result instead of throwing.
 */
export function defineSpecialist(id: SpecialistAgentId, check: RuleCheck): SpecialistAgent {
  return {
    id,
    async run(ctx: SpecialistContext): Promise<AgentResult> {
      const started = performance.now();
      const attempt = ctx.attempt ?? 1;
      const elapsed = () => Math.round(performance.now() - started);
      try {
        const outcome = check(ctx.case, ctx.reference, ctx.now);
        const findings = outcome.findings.map((f) => Finding.parse(f)).sort(bySeverityDesc);
        const status = statusFromFindings(findings);
        const llm = await ctx.llm.complete(
          {
            seed: `${ctx.seed}|${id}|${attempt}`,
            task: { kind: 'summarize_findings', agentId: id, status, findings, subject: ctx.case.applicantName },
          },
          { signal: ctx.signal, onToken: ctx.onToken },
        );
        return AgentResult.parse({
          agentId: id,
          status,
          confidence: outcome.confidence,
          findings,
          summary: llm.text,
          durationMs: elapsed(),
          attempt,
          riskScore: outcome.riskScore,
        });
      } catch (err) {
        return AgentResult.parse({
          agentId: id,
          status: 'ERROR',
          confidence: 0,
          findings: [],
          summary: '',
          durationMs: elapsed(),
          attempt,
          error: describeError(err),
        });
      }
    },
  };
}
