// The documents bucket of the 006 specs [US-042] [US-043] [FR-114] [FR-116] (CL-04, CL-07, CL-09): presigned POSTs of the
// upload (counted, optionally held so the progress state can be observed, or refused), page images and thumbnails
// (a flat PNG, or 403 for the addresses listed in `expired`), and the original of a download (as an attachment).
// Installed after the 003 pets overlay, it replaces that overlay's bucket route for the page. Synthetic data only.
import type { Page, Route } from '@playwright/test';
import { makePng, STORAGE_ORIGIN } from './pets-api.ts';

export interface StorageGate {
  /** Presigned POSTs received (including the ones answered with an error). */
  posts: { url: string; status: number }[];
  /** GET requests received, by URL (images and downloads). */
  gets: string[];
  /** Status of the next POSTs (default 204). */
  postStatus: number;
  /** Addresses (substring of the URL) answered 403 instead of an image. */
  expired: Set<string>;
  /** The next POSTs wait until `release()`. */
  hold: () => void;
  release: () => void;
}

export async function installStorageGate(page: Page): Promise<StorageGate> {
  let open: (() => void) | null = null;
  let gate: Promise<void> | null = null;
  const state: StorageGate = {
    posts: [],
    gets: [],
    postStatus: 204,
    expired: new Set(),
    hold: () => {
      gate ??= new Promise<void>((resolve) => {
        open = resolve;
      });
    },
    release: () => {
      open?.();
      open = null;
      gate = null;
    },
  };
  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    const url = request.url();
    const cors = { 'access-control-allow-origin': request.headers().origin ?? '*' };
    if (request.method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          ...cors,
          'access-control-allow-methods': 'POST, GET',
          'access-control-allow-headers': '*',
        },
      });
    }
    if (request.method() === 'POST') {
      if (gate) await gate;
      state.posts.push({ url, status: state.postStatus });
      return route.fulfill({ status: state.postStatus, headers: cors });
    }
    state.gets.push(url);
    if ([...state.expired].some((part) => url.includes(part))) {
      return route.fulfill({ status: 403, headers: cors, body: 'expired' });
    }
    if (url.includes('/orig-')) {
      return route.fulfill({
        status: 200,
        headers: {
          ...cors,
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="document.pdf"',
        },
        body: Buffer.from('%PDF-1.4 synthetic'),
      });
    }
    return route.fulfill({ status: 200, contentType: 'image/png', body: makePng(64, 48) });
  };
  await page.route(`${STORAGE_ORIGIN}/**`, handle);
  return state;
}
