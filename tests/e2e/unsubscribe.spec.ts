// Public one-click unsubscribe with mocked network [US-037] [FR-103] [NFR-022] [NFR-024]: the signed token is read
// from the URL fragment, removed from the address bar [S-9], and posted once (after a short delay), with no bearer; invalid and failing cases; FR and EN; axe (WCAG 2.1 A/AA)
// at 320 px and desktop (project matrix). A visitor: nobody signs in.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/mock-cognito.ts';
import { VALID_UNSUBSCRIBE_TOKEN, installPublicReminders } from './fixtures/reminders-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll, setLang } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

test.describe('[US-037] [FR-103] unsubscribe page', () => {
  test('[US-037] [FR-103] a valid token in the fragment unsubscribes once, without credentials', async ({
    page,
    backend,
  }) => {
    void backend;
    const reminders = await installPublicReminders(page);
    await page.goto(`/email/unsubscribe#t=${VALID_UNSUBSCRIBE_TOKEN}`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Unsubscribe from reminder emails' }),
    ).toBeVisible();
    await expect(page.getByText('You will no longer receive reminder emails.')).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByRole('link', { name: 'Manage my notification preferences' }),
    ).toBeVisible();

    const posts = reminders.callsTo('POST', /\/v1\/email\/unsubscribe/);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.path).toBe(`/v1/email/unsubscribe?t=${VALID_UNSUBSCRIBE_TOKEN}`);
    expect(posts[0]?.headers.authorization).toBeUndefined();
    // [S-9] The token is removed from the address bar after it is read: no fragment, no query.
    expect(new URL(page.url()).search).toBe('');
    expect(new URL(page.url()).hash).toBe('');
    await checkPage(page);
  });

  test('[US-037] [FR-103] a page without a token explains that the link is not valid and sends nothing', async ({
    page,
    backend,
  }) => {
    void backend;
    const reminders = await installPublicReminders(page);
    await page.goto('/email/unsubscribe');
    await expect(page.getByText('This unsubscribe link is not valid.')).toBeVisible();
    expect(reminders.callsTo('POST', /unsubscribe/)).toHaveLength(0);
    await checkPage(page);
  });

  test('[US-037] [FR-103] a token the server rejects gives a retryable failure', async ({
    page,
    backend,
  }) => {
    void backend;
    const reminders = await installPublicReminders(page);
    await page.goto('/email/unsubscribe#t=abc.def');
    await expect(page.getByText('Unsubscribing did not work.')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(reminders.callsTo('POST', /unsubscribe/)).toHaveLength(1);
    await checkPage(page);
  });

  test('[US-037] [FR-103] a temporary failure can be retried and then succeeds', async ({
    page,
    backend,
  }) => {
    void backend;
    const reminders = await installPublicReminders(page);
    reminders.unsubscribeFailuresLeft = 1;
    await page.goto(`/email/unsubscribe#t=${VALID_UNSUBSCRIBE_TOKEN}`);
    await expect(page.getByText('Unsubscribing did not work.')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('You will no longer receive reminder emails.')).toBeVisible({
      timeout: 15_000,
    });
    expect(reminders.callsTo('POST', /unsubscribe/)).toHaveLength(2);
  });
});

test.describe('[US-037] [NFR-022] [NFR-024] French', () => {
  test('[US-037] [NFR-022] the page is in French and passes axe', async ({ page, backend }) => {
    void backend;
    await setLang(page, 'fr');
    await installPublicReminders(page);
    await page.goto(`/email/unsubscribe#t=${VALID_UNSUBSCRIBE_TOKEN}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Désabonnement');
    await expect(page.getByRole('status').or(page.getByRole('alert')).first()).toBeAttached();
    await expect(page.locator('.ui-alert, [role="alert"]').first()).toBeVisible();
    await checkPage(page);
  });
});
