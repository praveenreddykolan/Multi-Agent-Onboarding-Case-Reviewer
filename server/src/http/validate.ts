import type { z } from 'zod';
import { HttpError } from './errors.js';

/**
 * Parses a request part with a zod schema. Throws a 400 listing every
 * problem with its path, e.g. `{ path: "documents.0.issueDate", message }`.
 */
export function parse<S extends z.ZodType>(schema: S, value: unknown, where: 'body' | 'query' | 'params'): z.output<S> {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  throw new HttpError(
    400,
    'VALIDATION_ERROR',
    `Invalid request ${where}`,
    result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  );
}
