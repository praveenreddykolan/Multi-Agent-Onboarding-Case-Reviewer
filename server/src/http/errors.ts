import type { ApiErrorCode } from '@app/shared';

/** An error with an HTTP status, turned into the standard `{ error }` body. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}
