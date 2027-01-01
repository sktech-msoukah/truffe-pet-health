// Shell layout stability [NFR-002] [NFR-022] [FU7-07] [FU8-06]: the header reserves its space, so the
// "Notifications" link never overlaps the language switcher at 768 px and the header keeps its height
// when the session resolves (signed-out, loading and signed-in states).
import type { Page } from '@playwright/test';
import { CLS_BUDGET, observeLayoutShift, readLayoutShift } from './fixtures/cls.ts';
import { expect, signInViaUi, test } from './fixtures/mock-cognito.ts';

const WIDTHS = [768, 1024] as const;

async function headerHeight(page: Page): Promise<number> {
  return page.evaluate(
    () => document.querySelector('.shell-header')?.getBoundingClientRect().height ?? -1,
  );
}

test.describe('[NFR-002] [FU7-07] [FU8-06] shell layout', () => {
  for (const width of WIDTHS) {
    test(`header height is the same signed out and signed in, no overlap, CLS within budget @${String(width)}`, async ({
      page,
      backend,
    }, info) => {
      test.skip(info.project.name !== 'chromium', 'desktop widths, chromium engine only');
      await page.setViewportSize({ width, height: 900 });
      backend.addUser({ email: 'ada@example.com', language: 'en' });

      await page.goto('/');
      await expect(
        page.locator('.shell-header').getByRole('link', { name: 'Sign in' }),
      ).toBeVisible();
      const signedOut = await headerHeight(page);

      await observeLayoutShift(page);
      await signInViaUi(page, 'ada@example.com');
      await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
      await expect(page.locator('.shell-bell')).toBeVisible();
      const signedIn = await headerHeight(page);
      expect(signedIn, 'header height signed in vs signed out').toBe(signedOut);

      const boxes = await page.evaluate(() => {
        const rect = (selector: string): DOMRect | null =>
          document.querySelector(selector)?.getBoundingClientRect() ?? null;
        return { bell: rect('.shell-bell'), lang: rect('.shell-header__inner .language-switcher') };
      });
      expect(boxes.bell).not.toBeNull();
      expect(boxes.lang).not.toBeNull();
      if (boxes.bell && boxes.lang) {
        const apart =
          boxes.bell.right <= boxes.lang.left + 0.5 ||
          boxes.lang.right <= boxes.bell.left + 0.5 ||
          boxes.bell.bottom <= boxes.lang.top + 0.5 ||
          boxes.lang.bottom <= boxes.bell.top + 0.5;
        expect(apart, 'bell and language switcher overlap').toBe(true);
      }

      // Full reload of the signed-in shell: the header must not move once the session resolves.
      await page.evaluate(() => {
        (window as unknown as { __cls: number }).__cls = 0;
      });
      await page.reload();
      await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
      const cls = await readLayoutShift(page);
      console.log(
        `CLS@${String(width)}=${String(cls)} header=${String(signedOut)}/${String(signedIn)}`,
      );
      expect(cls, `CLS @${String(width)}`).toBeLessThanOrEqual(CLS_BUDGET);
      expect(await headerHeight(page)).toBe(signedOut);
    });
  }
});
