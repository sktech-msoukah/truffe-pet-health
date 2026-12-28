// Shared helpers of the feedback dialogs [US-072] [FR-211] (CL-17, CL-18): the route pattern sent as `context.screen`
// and the mapping of API errors to i18n keys (namespace `feedback`).
import { FEEDBACK_SCREEN_PATTERN } from '@truffe-pet-health/shared/feedback/limits';
import { useLocation, useParams } from 'react-router';
import { ApiClientError } from '../api/client.ts';

/**
 * The route pattern of a location: every path segment equal to a route parameter value becomes `:name`
 * (`/app/pets/ABC` gives `/app/pets/:petid`). `undefined` when the result is not an accepted pattern, so an id or a
 * query never leaves the browser.
 */
export function screenPattern(
  pathname: string,
  params: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const byValue = new Map<string, string>();
  for (const [name, value] of Object.entries(params)) {
    if (value && name !== '*') byValue.set(value, name);
  }
  const segments = pathname.split('/').map((segment) => {
    const name = byValue.get(decodeURIComponent(segment));
    return name ? `:${name}` : segment;
  });
  // The wire pattern is lower case (`/app/pets/:petid`): parameter names are lower-cased with the rest.
  const pattern = (segments.join('/').replace(/\/+$/, '') || '/').toLowerCase();
  return FEEDBACK_SCREEN_PATTERN.test(pattern) ? pattern : undefined;
}

export function useScreenPattern(): string | undefined {
  const { pathname } = useLocation();
  const params = useParams();
  try {
    return screenPattern(pathname, params);
  } catch {
    return undefined;
  }
}

/** Key (namespace `feedback`) of the message for a failed submission. */
export function feedbackErrorKey(error: unknown, kind: 'dialog' | 'report'): string {
  if (error instanceof ApiClientError) {
    if (error.status === 429) return 'dialog.rateLimited';
    if (kind === 'report') {
      if (error.status === 409 && error.details?.reason === 'import_not_ready') {
        return 'report.importNotReady';
      }
      if (error.status === 404) return 'report.notFound';
    }
  }
  return kind === 'report' ? 'report.sendFailed' : 'dialog.sendFailed';
}
