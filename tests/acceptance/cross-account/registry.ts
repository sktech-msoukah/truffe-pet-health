/**
 * Cross-account route registry [PFR-026, NFR-010].
 *
 * NFR-010: no user may read or modify another user's resources, and such attempts
 * MUST return "not found" (HTTP 404, never 403, so the existence of the resource is not revealed).
 *
 * How to add an entry (from slice 001 onwards): in the slice that introduces an
 * owner-scoped route, append an object to `crossAccountRegistry` below:
 *
 *   {
 *     routeKey: 'GET /pets/{petId}',
 *     buildRequest: (owner) => ({ method: 'GET', path: `/pets/${owner.resourceIds['petId']}` }),
 *     expectedStatus: 404,
 *   }
 *
 * `buildRequest` receives identifiers of resources owned by user A and returns the request
 * that user B (a different, signed-in user) will send. The suite asserts the response is 404.
 * `routeKey` is `METHOD /path` and must be unique in the registry.
 */

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** Identifiers of the resources owned by user A, supplied by the acceptance environment. */
export interface OwnerIds {
  readonly ownerId: string;
  /** Extra resource ids keyed by name, e.g. `petId`. */
  readonly resourceIds: Readonly<Record<string, string>>;
}

export interface CrossAccountRequest {
  readonly method: HttpMethod;
  /** Path relative to the API base URL, starting with `/`. */
  readonly path: string;
  readonly body?: unknown;
}

export interface CrossAccountEntry {
  /** `METHOD /path`, unique across the registry. */
  readonly routeKey: string;
  readonly buildRequest: (ownerIds: OwnerIds) => CrossAccountRequest;
  /** Always 404: cross-account access must look like a missing resource (NFR-010). */
  readonly expectedStatus: 404;
}

/** Slices append their entries here. Empty in 000: the suite is skipped with a note. */
export const crossAccountRegistry: CrossAccountEntry[] = [];

const ROUTE_KEY_PATTERN = new RegExp(`^(${HTTP_METHODS.join('|')}) /\\S*$`);

export function isValidRouteKey(routeKey: string): boolean {
  return ROUTE_KEY_PATTERN.test(routeKey);
}

/** Returns a list of problems with an entry (empty when valid). */
export function validateEntry(entry: CrossAccountEntry): string[] {
  const problems: string[] = [];
  if (!isValidRouteKey(entry.routeKey)) {
    problems.push(`routeKey "${entry.routeKey}" must have the format "METHOD /path"`);
  }
  if (typeof entry.buildRequest !== 'function') {
    problems.push(`${entry.routeKey}: buildRequest must be a function`);
  }
  if ((entry.expectedStatus as number) !== 404) {
    problems.push(`${entry.routeKey}: expectedStatus must be 404 (NFR-010)`);
  }
  return problems;
}

/** Route keys that appear more than once. */
export function findDuplicateRouteKeys(entries: readonly CrossAccountEntry[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { routeKey } of entries) {
    if (seen.has(routeKey)) duplicates.add(routeKey);
    seen.add(routeKey);
  }
  return [...duplicates];
}

/** Throws with every problem found (invalid entries and duplicates). */
export function assertRegistryValid(entries: readonly CrossAccountEntry[]): void {
  const problems = entries.flatMap(validateEntry);
  for (const key of findDuplicateRouteKeys(entries)) {
    problems.push(`duplicate routeKey "${key}"`);
  }
  if (problems.length > 0) {
    throw new Error(`Invalid cross-account registry:\n- ${problems.join('\n- ')}`);
  }
}

/**
 * Routes that act ONLY on the token `sub` and take no resource identifier (NFR-010, slice 001): there is no
 * user-B-reads-user-A request to build, so they are listed here instead of `crossAccountRegistry`. The identity
 * acceptance suite checks that each of them answers for the caller's own account and ignores any `sub` smuggled
 * in the body.
 */
export const selfOnlyRoutes: readonly string[] = [
  'GET /v1/me/session',
  'PUT /v1/me/language',
  'POST /v1/me/password',
  'POST /v1/me/sign-out-all',
  'POST /v1/me/mfa/setup',
  'POST /v1/me/mfa/enable',
  'POST /v1/me/consents',
  'POST /v1/me/mfa/disable',
];
