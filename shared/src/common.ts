import { z } from 'zod';

/** Calendar date, `YYYY-MM-DD`. */
export const IsoDate = z.iso.date();

/** Timestamp, ISO 8601 with timezone (e.g. `2026-12-09T06:13:56.271Z`). */
export const IsoDateTime = z.iso.datetime({ offset: true });

/** ISO 3166-1 alpha-2 country code, e.g. `GB`, `IN`. */
export const CountryCode = z
  .string()
  .regex(/^[A-Z]{2}$/, 'Expected a 2-letter ISO country code (upper case)');

export const Id = z.string().min(1);
