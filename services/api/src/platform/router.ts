// HTTP router of the multi-route context Lambdas [PFR-015] [NFR-029].
// Thin layer over `@middy/http-router`: same routes, plus a not-found handler that tells an unknown path
// (404 `NOT_FOUND`) from a known path called with another method (405 `METHOD_NOT_ALLOWED`); middy itself
// answers 404 in both cases. Both errors go through the platform error handler (contract error model).
import type { MiddyfiedHandler } from '@middy/core';
import httpRouterHandler, { type Route } from '@middy/http-router';
import { MethodNotAllowedError, NotFoundError } from './errors.ts';
import type { HttpEvent, HttpResult } from './middleware/types.ts';

export type HttpRoute = Route<HttpEvent, HttpResult>;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Matcher of a route path: `{param}` is one segment, `{proxy+}` any rest; one trailing slash is ignored. */
export const pathMatcher = (routePath: string): RegExp => {
  const trimmed = routePath.length > 1 ? routePath.replace(/\/$/, '') : routePath;
  const source = trimmed
    .split(/(\{[^}]+\})/)
    .map((part) => {
      if (/^\{[^}]+\+\}$/.test(part)) return '.*';
      if (/^\{[^}]+\}$/.test(part)) return '[^/]+';
      return escapeRegExp(part);
    })
    .join('');
  return new RegExp(`^${source}/?$`);
};

/** Methods declared for `path` across the routes (empty when the path is unknown). */
export const allowedMethods = (routes: readonly HttpRoute[], path: string): string[] => [
  ...new Set(routes.filter((r) => pathMatcher(r.path).test(path)).map((r) => r.method)),
];

/** Not-found handler of the router: 405 when the path exists with other methods, else 404. */
export const routeNotFound =
  (routes: readonly HttpRoute[]) =>
  ({ path }: { method: string; path: string }): never => {
    if (allowedMethods(routes, path).length > 0) throw new MethodNotAllowedError();
    throw new NotFoundError();
  };

/** `@middy/http-router` handler with the 404/405 distinction. Wrap it with `withPlatform()`. */
export const httpRouter = (routes: HttpRoute[]): MiddyfiedHandler<HttpEvent, HttpResult> =>
  httpRouterHandler<HttpEvent, HttpResult>({ routes, notFoundResponse: routeNotFound(routes) });
