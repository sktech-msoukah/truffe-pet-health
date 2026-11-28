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
      logger.error('Request failed', { errorCode: body.code, statusCode, error });
    } else {
      logger.info('Request rejected', { errorCode: body.code, statusCode });
    }
    // No return value: the remaining onError middleware (correlation id, Powertools cleanup) still run.
    request.response = errorResponse(statusCode, body, {
      correlationId: request.context.correlationId,
    });
  },
});
