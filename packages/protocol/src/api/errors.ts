import { z } from 'zod';
import { type Said, SaidSchema, sentenceOf } from '../sentences.ts';

/** Board HTTP API, version 1. Every reason why the board says no. */

export const ERROR_CODES = {
  bad_request: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  gone: 410,
  too_large: 413,
  unprocessable: 422,
  rate_limited: 429,
  upstream_unavailable: 502,
  paused: 503,
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;
/** The service also sends a `message` for whoever asks it by hand. No program of ours may show that. */
export const ErrorSchema = z.object({ error: SaidSchema.extend({ code: z.string() }) });

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly said: Said;
  /** For whoever asks by hand. It can hold words of strangers, so no program shows it. */
  readonly detail: string;
  constructor(code: ErrorCode, said: Said, detail = '') {
    super(`${sentenceOf(said)}${detail && ` ${detail}`}`);
    this.code = code;
    this.said = said;
    this.detail = detail;
  }
}
