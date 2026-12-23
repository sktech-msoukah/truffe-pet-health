// Privacy and data with mocked network [US-010] [US-011] [FR-020] [FR-021] [FR-022] [FR-023]
// [NFR-022]: export request, status, rate limit, download and expiry; delete-account dialog used
// with the keyboard only. Axe and the 320 px reflow check run on every screen.
import { expect, test } from './fixtures/mock-cognito.ts';
import { exportId } from './fixtures/account-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll, signInAs } from './fixtures/screens.ts';

test.describe('[US-010] [FR-020] [FR-021] [FR-022] data export', () => {
  test('[US-010] [FR-021] request, status then download of the export', async ({
    page,
    backend,
  }) => {
    const { api } = await signInAs(page, backend);
    api.autoReady = false; // keep the export "in progress" until the status was asserted
    await page.goto('/app/settings/privacy');
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy and data' })).toBeVisible();
    await expect(page.getByText('You have not requested any export yet.')).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);

    await page.getByRole('button', { name: 'Request an export' }).click();
    await expect(
      page.getByText('Export requested. You will be notified when it is ready.'),
    ).toBeVisible();
    expect(
      api.calls.filter((c) => c.method === 'POST' && c.path === '/v1/me/exports'),
    ).toHaveLength(1);
    await expect(page.getByText('In progress')).toBeVisible();
    await expect(
      page.getByRole('button', { name: /Request an export|Request a new export/ }),
    ).toBeDisabled();

    // The list polls every 5 s while an export is pending: it becomes ready.
    api.autoReady = true;
    const downloadButton = page.getByRole('button', { name: 'Download the export' });
    await expect(downloadButton).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/Your export is ready until/)).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);

    // The signed URL is fetched on click, then the browser downloads the archive.
    expect(api.downloads).toHaveLength(0);
    if (page.context().browser()?.browserType().name() === 'webkit') {
      // Known Playwright limitation: WebKit does not emit the `download` event for an attachment
      // response served through `route.fulfill` (the wait times out). The signed URL fetch and the
      // "download started" confirmation are still asserted; chromium and firefox check the file.
      test.info().annotations.push({
        type: 'known-issue',
        description: 'WebKit: no download event for a route.fulfill attachment',
      });
      await downloadButton.click();
      await expect(page.getByText('Your download is starting.')).toBeVisible();
      await expect.poll(() => api.downloads.length).toBe(1);
      return;
    }
    const [download] = await Promise.all([page.waitForEvent('download'), downloadButton.click()]);
    expect(download.suggestedFilename()).toBe('truffe-export.zip');
    expect(api.downloads).toHaveLength(1);
  });

  test('[US-010] [FR-020] a second request within 24 h shows when the next one is possible (429)', async ({
    page,
    backend,
  }) => {
    const { api } = await signInAs(page, backend);
    api.exportRateLimitedUntil = new Date(Date.now() + 20 * 3_600_000).toISOString();
    await page.goto('/app/settings/privacy');
    await page.getByRole('button', { name: 'Request an export' }).click();
    await expect(page.getByText(/You can request a new export on/)).toBeVisible();
    await expectNoAxeViolations(page);
  });

  test('[US-010] [FR-022] an expired or failed export cannot be downloaded', async ({
    page,
    backend,
  }) => {
    const { api } = await signInAs(page, backend);
    const past = new Date(Date.now() - 3_600_000).toISOString();
    api.exports = [
      {
        exportId: exportId(1),
        status: 'ready',
        requestedAt: new Date(Date.now() - 9 * 86_400_000).toISOString(),
        readyAt: new Date(Date.now() - 8 * 86_400_000).toISOString(),
        availableUntil: past,
      },
      {
        exportId: exportId(2),
        status: 'failed',
        requestedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      },
    ];
    await page.goto('/app/settings/privacy');
    await expect(page.getByText('This export has expired.')).toBeVisible();
    await expect(page.getByText('This export failed. Request a new one.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Download the export' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Request a new export' })).toBeEnabled();
    await expectNoHorizontalScroll(page);
    await expectNoAxeViolations(page);
  });

  test('[US-010] [FR-021] the "export ready" banner deep-links to the export row', async ({
    page,
    backend,
  }) => {
    const id = exportId(7);
    const { api } = await signInAs(page, backend, {
      exportReady: {
        exportId: id,
        availableUntil: new Date(Date.now() + 86_400_000).toISOString(),
      },
    });
    api.exports = [
      {
        exportId: id,
        status: 'ready',
        requestedAt: new Date(Date.now() - 3_600_000).toISOString(),
        readyAt: new Date().toISOString(),
        availableUntil: new Date(Date.now() + 86_400_000).toISOString(),
      },
    ];
    await page.goto('/app');
    await page.getByRole('link', { name: 'Go to my export' }).click();
    await expect(page).toHaveURL(new RegExp(`/app/settings/privacy\\?export=${id}`));
    await expect(page.getByRole('listitem', { name: /Export requested on/ })).toBeFocused();
  });
});

test.describe('[US-011] [FR-023] delete my account', () => {
  test('[US-011] [FR-023] keyboard only: open, validate, escape, confirm, confirmation page', async ({
    page,
    backend,
  }) => {
    const { api, user } = await signInAs(page, backend);
    await page.goto('/app/settings/privacy');
    const opener = page.getByRole('button', { name: 'Delete my account' });
    await opener.focus();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog', { name: 'Delete my account permanently?' });
    await expect(dialog).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);

    // Escape closes the dialog and focus returns to the button that opened it.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();

    // Reopen, submit empty: the error summary names the missing fields, nothing is sent.
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    const confirm = dialog.getByRole('button', { name: 'Delete my account permanently' });
    await confirm.focus();
    await page.keyboard.press('Enter');
    await expect(
      dialog.getByText('Check the box to confirm that you understand.').first(),
    ).toBeVisible();
    expect(api.calls.filter((c) => c.path === '/v1/me/deletion')).toHaveLength(0);

    // A wrong password is refused by the server.
    await dialog.locator('input[type="password"]').fill('not-the-password');
    const understand = dialog.getByRole('checkbox', { name: 'I understand this is permanent' });
    await understand.focus();
    await page.keyboard.press('Space');
    await expect(understand).toBeChecked();
    await confirm.focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByText('Password or code incorrect.')).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });

    // The right password: 202, then the public confirmation page and a local sign-out.
    await dialog.locator('input[type="password"]').fill(user.password);
    await confirm.focus();
    await page.keyboard.press('Enter');
    await page.waitForURL('**/account-deleted');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Your account has been deleted' }),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectNoAxeViolations(page);
    expect(api.calls.filter((c) => c.path === '/v1/me/deletion')).toHaveLength(2);
  });
});
