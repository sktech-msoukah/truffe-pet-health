// Network mock of 011 health summary [FR-177] [FR-178]: `POST /v1/pets/:petId/summary` answers a tiny valid PDF by
// default. `state.failWith` turns the next answers into an error (status, code, headers). Synthetic data only.
import type { Page, Route } from '@playwright/test';
import { API_ORIGIN } from './mock-cognito.ts';

export interface ReportsApi {
  /** Bodies received, in order (owner data is visible here for assertions, never stored elsewhere). */
  requests: Record<string, unknown>[];
  /** When set, the route answers this error instead of the PDF. */
  failWith: {
    status: number;
    code: string;
    message?: string;
    headers?: Record<string, string>;
  } | null;
}

const MINIMAL_PDF = [
  '%PDF-1.4',
  '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
  '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
  '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj',
  'trailer<</Root 1 0 R>>',
  '%%EOF',
].join('\n');

/** Default handler; registered later = runs first, so a spec can still overlay its own. */
export async function installReportsApi(page: Page): Promise<ReportsApi> {
  const state: ReportsApi = { requests: [], failWith: null };
  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id,content-disposition,retry-after',
      vary: 'origin',
    };
    if (request.method() === 'OPTIONS') return route.fallback();
    if (request.method() !== 'POST') return route.fallback();
    const body: unknown = request.postDataJSON();
    state.requests.push(body as Record<string, unknown>);
    if (state.failWith) {
      const { status, code, message, headers } = state.failWith;
      return route.fulfill({
        status,
        headers: { ...cors, ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ code, message: message ?? 'errors.unknown' }),
      });
    }
    return route.fulfill({
      status: 200,
      headers: {
        ...cors,
        'content-type': 'application/pdf',
        'cache-control': 'no-store',
        'content-disposition': 'attachment; filename="health-summary.pdf"',
      },
      body: MINIMAL_PDF,
    });
  };
  const origin = API_ORIGIN.replace(/[.]/g, '[.]');
  await page.route(new RegExp(`^${origin}/v1/pets/[^/]+/summary([?].*)?$`), handle);
  return state;
}
