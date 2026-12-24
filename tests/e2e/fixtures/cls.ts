// Cumulative layout shift of a page load [NFR-002]: a `PerformanceObserver` on `layout-shift` entries,
// installed before the document starts (Chromium only: Firefox and WebKit do not expose the entry type).
import type { Page } from '@playwright/test';

export const CLS_BUDGET = 0.1;

export async function observeLayoutShift(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const holder = window as unknown as { __cls: number };
    holder.__cls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { value: number; hadRecentInput: boolean };
          if (!shift.hadRecentInput) holder.__cls += shift.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    } catch {
      /* entry type not supported */
    }
  });
}

/** Score after the page settled (one short, bounded pause so late shifts are recorded). */
export async function readLayoutShift(page: Page): Promise<number> {
  await page.waitForTimeout(400);
  return page.evaluate(() => (window as unknown as { __cls: number }).__cls);
}
