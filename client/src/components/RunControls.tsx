import type { AutonomyMode, OnboardingCase } from '@app/shared';
import { useState } from 'react';
import { errorMessage } from '../api/client';
import { useStartReview } from '../api/hooks';
import { MODE_LABEL } from '../lib/format';

const REVIEWABLE = new Set(['SUBMITTED', 'AWAITING_HUMAN']);

const WHY_NOT: Record<string, string> = {
  IN_REVIEW: 'A review is running.',
  DECIDED: 'This case is decided.',
  NEEDS_INFO: 'Waiting for the applicant to send more information.',
  DRAFT: 'Submit the case first.',
};

export function RunControls({ c, onStarted }: { c: OnboardingCase; onStarted: (runId: string) => void }) {
  const [mode, setMode] = useState<AutonomyMode | ''>('');
  const start = useStartReview(c.id);
  const canRun = REVIEWABLE.has(c.status);
  const defaultLabel = c.autonomyModeOverride ? `Case setting (${MODE_LABEL[c.autonomyModeOverride]})` : 'Server default';

  return (
    <div className="run-controls">
      <label>
        Mode
        <select value={mode} onChange={(e) => setMode(e.target.value as AutonomyMode | '')} disabled={!canRun}>
          <option value="">{defaultLabel}</option>
          <option value="ALWAYS_HUMAN">Always human: a person approves every case</option>
          <option value="EXCEPTIONS_ONLY">Exceptions only: rules apply routine outcomes</option>
        </select>
      </label>
      <button
        className="btn btn-primary"
        disabled={!canRun || start.isPending}
        title={canRun ? undefined : WHY_NOT[c.status]}
        onClick={() => start.mutate(mode || undefined, { onSuccess: (r) => onStarted(r.runId) })}
      >
        {c.status === 'IN_REVIEW' ? 'Reviewing…' : c.status === 'AWAITING_HUMAN' ? 'Run review again' : 'Run review'}
      </button>
      {!canRun && <span className="muted small">{WHY_NOT[c.status]}</span>}
      {start.isError && <p className="error">{errorMessage(start.error)}</p>}
    </div>
  );
}
