import type { RunEvent, RunEventType, TraceActor } from '@app/shared';
import type { ReviewStore } from '../db/index.js';

export type RunEventListener = (event: RunEvent) => void;

/** Numbers events, saves each one, then passes it to the listener (e.g. SSE). */
export class TraceWriter {
  private seq = 0;
  readonly events: RunEvent[] = [];

  constructor(
    private readonly store: ReviewStore,
    private readonly runId: string,
    private readonly clock: () => Date,
    private readonly listener?: RunEventListener,
  ) {}

  emit(type: RunEventType, actor: TraceActor, payload: Record<string, unknown> = {}): RunEvent {
    const event: RunEvent = {
      runId: this.runId,
      seq: ++this.seq,
      type,
      actor,
      payload,
      createdAt: this.clock().toISOString(),
    };
    // Saved before it is broadcast, so the saved trace is never behind what a viewer saw.
    this.store.appendEvent(event);
    this.events.push(event);
    try {
      this.listener?.(event);
    } catch (err) {
      // A broken listener must not break the review.
      console.error('Run event listener failed:', err);
    }
    return event;
  }
}
