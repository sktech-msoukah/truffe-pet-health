// Retry of one page extraction (D7, D8) [NFR-027]: 3 retries at most (4 attempts), backoff 1 / 4 / 10 s with full
// jitter, `invalid` retried once, `timeout` and `fatal` never. The sleep and the random source are injected.
import { ExtractorError } from './extractor.ts';

export const BACKOFF_MS = [1_000, 4_000, 10_000] as const;
export const MAX_RETRIES = 3;
export const MAX_INVALID_RETRIES = 1;

export interface RetryOptions {
  /** When aborted (another lane failed), a failed attempt is not retried and no backoff is slept (CR-007-04). */
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `fn` until it succeeds or the budget is spent. Returns the value and the number of attempts. On failure
 * throws the last `ExtractorError` with `attempts` set (non-extractor errors become `fatal`).
 */
export async function retryExtraction<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<{ value: T; attempts: number }> {
  const sleep = options.sleep ?? realSleep;
  const random = options.random ?? Math.random;
  let attempt = 0;
  let invalidRetries = 0;
  for (;;) {
    attempt += 1;
    try {
      return { value: await fn(attempt), attempts: attempt };
    } catch (error) {
      const err =
        error instanceof ExtractorError
          ? error
          : new ExtractorError('fatal', error instanceof Error ? error.name : 'UnknownError');
      err.attempts = attempt;
      const retries = attempt - 1;
      const canRetry =
        retries < MAX_RETRIES &&
        (err.kind === 'retryable' ||
          (err.kind === 'invalid' && invalidRetries < MAX_INVALID_RETRIES));
      if (canRetry && options.signal?.aborted === true) err.cutShort = true;
      if (!canRetry || options.signal?.aborted === true) throw err;
      if (err.kind === 'invalid') invalidRetries += 1;
      const base = BACKOFF_MS[Math.min(retries, BACKOFF_MS.length - 1)] ?? 10_000;
      await sleep(Math.floor(random() * base));
    }
  }
}
