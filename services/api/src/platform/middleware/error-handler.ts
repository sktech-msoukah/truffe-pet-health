// Error handler middleware [PFR-015] [NFR-029].
// Turns any thrown value into the contract error model with `toApiError()` (errors.ts): typed `AppError`s
// keep their code, middy `HttpError`s (http-router 404/405) map to their code, anything else becomes
// 500 `INTERNAL_ERROR`. The response never holds a stack trace, an internal message or an input value.
// Every failure is logged with its code under `errorCode` (and the correlation id of the logger);
// only unexpected failures (5xx) log the error object, for diagnosis.
import type { Logger } from '@aws-lambda-powertools/logger';
import { toApiError } from '../errors.ts';
import { errorResponse } from '../http.ts';
import type { PlatformMiddleware } from './types.ts';

const STRIPPED_KEYS = new Set(['Item', 'Attributes', 'Items', 'Key']);
const MAX_CAUSE_DEPTH = 5;

/**
 * Copy of an error that is safe to log (CL-20, NFR-014): drops the DynamoDB item images that condition failures
 * carry (`Item`, `Attributes`, `CancellationReasons[].Item`, also down the `cause` chain), keeping only the reason
 * codes. Item images hold personal data (pet name, notes, identification numbers).
 */
export const sanitizeError = (error: unknown, depth = 0): unknown => {
  if (!(error instanceof Error))
    return typeof error === 'object' && error !== null ? 'non-error object' : error;
  const copy = new Error(error.message);
  copy.name = error.name;
  if (error.stack !== undefined) copy.stack = error.stack;
  const source = error as unknown as Record<string, unknown>;
  const target = copy as unknown as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    if (STRIPPED_KEYS.has(key) || key === 'cause') continue;
    if (key === 'CancellationReasons' && Array.isArray(source[key])) {
      target[key] = (source[key] as ({ Code?: string } | null)[]).map((r) => ({
        Code: r?.Code,
      }));
    } else {
      target[key] = source[key];
    }
  }
  if (error.cause !== undefined && depth < MAX_CAUSE_DEPTH) {
    copy.cause = sanitizeError(error.cause, depth + 1);
  }
  return copy;
};

export interface ErrorHandlerOptions {
  logger: Logger;
}

export const errorHandler = ({ logger }: ErrorHandlerOptions): PlatformMiddleware => ({
  name: 'platform-error-handler',
  onError: (request) => {
    // Already answered by a later middleware: nothing to do.
    if (request.response !== undefined && request.response !== null) return;
    const { error } = request;
    const { statusCode, body } = toApiError(error);
    if (statusCode >= 500) {
      logger.error('Request failed', {
        errorCode: body.code,
        statusCode,
        error: sanitizeError(error),
      });
    } else {
      logger.info('Request rejected', { errorCode: body.code, statusCode });
    }
    // No return value: the remaining onError middleware (correlation id, Powertools cleanup) still run.
    request.response = errorResponse(statusCode, body, {
      correlationId: request.context.correlationId,
    });
  },
});
