// Request validation middleware [PFR-015] [NFR-009] [NFR-029].
// Parses path parameters, query string and JSON body with the Zod schemas of packages/shared. A failure
// gives 400 `VALIDATION_FAILED` with `details: { issues: [{ path, code }] }` only: never the input values nor
// the Zod messages (they may quote the input), so no personal or health data reaches the response or logs.
import type { z } from 'zod';
import { ValidationError } from '../errors.ts';
import type { HttpEvent, PlatformMiddleware, ValidatedInput } from './types.ts';

/** Part of the request a validation issue refers to (first element of `path`). */
export type RequestLocation = 'path' | 'query' | 'body';

export type IssuePath = (string | number)[];

export interface ValidationIssue {
  path: IssuePath;
  code: string;
}

/** Upper bound of issues returned to the client (bounded response size). */
export const MAX_VALIDATION_ISSUES = 20;

export interface RequestSchemas<TPath = unknown, TQuery = unknown, TBody = unknown> {
  path?: z.ZodType<TPath>;
  query?: z.ZodType<TQuery>;
  body?: z.ZodType<TBody>;
}

/** Wire code of an issue: a refine's `params.code` (contract codes such as `one_decimal_max`) else the Zod code. */
const wireCode = (issue: z.core.$ZodIssue): string => {
  if (issue.code !== 'custom') return issue.code;
  const code = (issue.params as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : issue.code;
};

/** Maps Zod issues to `{ path, code }` (prefixed with the request location). Values are dropped. */
export const toValidationIssues = (
  location: RequestLocation,
  issues: readonly z.core.$ZodIssue[],
): ValidationIssue[] =>
  issues.map((issue) => ({
    path: [location, ...issue.path.map((key) => (typeof key === 'number' ? key : String(key)))],
    code: wireCode(issue),
  }));

/** `ValidationError` with the contract details shape. */
export const validationFailed = (issues: ValidationIssue[]): ValidationError =>
  new ValidationError({ details: { issues: issues.slice(0, MAX_VALIDATION_ISSUES) } });

/** Decodes the raw body (base64 when flagged) and parses it as JSON; `undefined` when absent or empty. */
export const parseJsonBody = (event: Pick<HttpEvent, 'body' | 'isBase64Encoded'>): unknown => {
  if (event.body === undefined || event.body === '') return undefined;
  const text = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw validationFailed([{ path: ['body'], code: 'invalid_json' }]);
  }
};

/**
 * Validates the parts of the request that have a schema. Parts without a schema are `undefined` (handlers
 * cannot read unvalidated input through `input`). All issues of all parts are reported together.
 */
export const parseRequest = <TPath = undefined, TQuery = undefined, TBody = undefined>(
  event: HttpEvent,
  schemas: RequestSchemas<TPath, TQuery, TBody>,
): ValidatedInput<TPath, TQuery, TBody> => {
  const issues: ValidationIssue[] = [];
  const check = <T>(
    location: RequestLocation,
    schema: z.ZodType<T> | undefined,
    value: () => unknown,
  ): T => {
    if (schema === undefined) return undefined as T;
    const result = schema.safeParse(value());
    if (result.success) return result.data;
    issues.push(...toValidationIssues(location, result.error.issues));
    return undefined as T;
  };
  const path = check('path', schemas.path, () => event.pathParameters ?? {});
  const query = check('query', schemas.query, () => event.queryStringParameters ?? {});
  const body = check('body', schemas.body, () => parseJsonBody(event));
  if (issues.length > 0) throw validationFailed(issues);
  return { path, query, body };
};

export const validate = <TPath = undefined, TQuery = undefined, TBody = undefined>(
  schemas: RequestSchemas<TPath, TQuery, TBody> = {},
): PlatformMiddleware => ({
  name: 'platform-validate',
  before: (request) => {
    request.context.input = parseRequest(request.event, schemas);
  },
});
