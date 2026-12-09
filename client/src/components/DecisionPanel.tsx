import type { HumanDecisionAction, OnboardingCase } from '@app/shared';
import { useEffect, useState } from 'react';
import { errorMessage } from '../api/client';
import { useDecision } from '../api/hooks';

const REVIEWER_KEY = 'reviewer-name';

/** Approve / reject / request info, for a case waiting for a person. */
export function DecisionPanel({ c }: { c: OnboardingCase }) {
  const [reviewer, setReviewer] = useState(() => localStorage.getItem(REVIEWER_KEY) ?? '');
  const [comment, setComment] = useState('');
  const [tried, setTried] = useState<HumanDecisionAction | null>(null);
  const decide = useDecision(c.id);

  useEffect(() => {
    localStorage.setItem(REVIEWER_KEY, reviewer);
  }, [reviewer]);

  const reviewerMissing = reviewer.trim() === '';
  const commentMissing = tried === 'REJECT' && comment.trim() === '';

  const submit = (action: HumanDecisionAction) => {
    setTried(action);
    if (reviewerMissing || (action === 'REJECT' && comment.trim() === '')) return;
    decide.mutate({ action, reviewer: reviewer.trim(), comment: comment.trim() });
  };

  return (
    <section className="card decision">
      <h2>Your decision</h2>
      <p className="small muted">The AI only recommended. Nothing happens to this case until you decide.</p>
      <label className="field">
        Reviewer
        <input
          value={reviewer}
          onChange={(e) => setReviewer(e.target.value)}
          placeholder="Your name"
          aria-invalid={tried !== null && reviewerMissing}
        />
        {tried !== null && reviewerMissing && <span className="error small">Enter your name.</span>}
      </label>
      <label className="field">
        Comment <span className="muted small">(required to reject)</span>
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={3}
          maxLength={2000}
          aria-invalid={commentMissing}
        />
        {commentMissing && <span className="error small">Say why you are rejecting.</span>}
      </label>
      <div className="decision-buttons">
        <button className="btn btn-good" disabled={decide.isPending} onClick={() => submit('APPROVE')}>
          Approve
        </button>
        <button className="btn btn-bad" disabled={decide.isPending} onClick={() => submit('REJECT')}>
          Reject
        </button>
        <button className="btn" disabled={decide.isPending} onClick={() => submit('REQUEST_INFO')}>
          Request info
        </button>
      </div>
      {decide.isError && <p className="error">{errorMessage(decide.error)}</p>}
    </section>
  );
}
