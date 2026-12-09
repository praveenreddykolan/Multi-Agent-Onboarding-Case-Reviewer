import type { ApiError } from '@app/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { SupervisorError } from '../orchestration/index.js';
import { HttpError } from './errors.js';

export const notFound: RequestHandler = (req, _res, next) => {
  next(new HttpError(404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`));
};

/** Turns any error into `{ error: { code, message, details? } }`. */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  let e: HttpError;
  if (err instanceof HttpError) {
    e = err;
  } else if (err instanceof SupervisorError) {
    e =
      err.code === 'CASE_NOT_FOUND'
        ? new HttpError(404, 'CASE_NOT_FOUND', err.message)
        : new HttpError(409, 'CASE_NOT_REVIEWABLE', err.message);
  } else if (err?.type === 'entity.parse.failed') {
    e = new HttpError(400, 'INVALID_JSON', 'Request body is not valid JSON');
  } else if (err?.type === 'entity.too.large') {
    e = new HttpError(413, 'VALIDATION_ERROR', 'Request body is too large');
  } else {
    console.error(err);
    e = new HttpError(500, 'INTERNAL_ERROR', 'Something went wrong');
  }
  const body: ApiError = { error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } };
  res.status(e.status).json(body);
};
