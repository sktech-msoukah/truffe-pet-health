// Back office [US-007] [US-065] [US-066] [FR-014] [FR-190] [FR-191] [FR-192] [FR-193] [FR-194]
// [NFR-022]: non-staff see a 404 page, staff without two-factor authentication get guidance, and
// support / admin search a user (exact e-mail), run actions with a reason, edit roles and read the
// audit log. Network mocked (fixtures/account-api.ts); axe and 320 px reflow on every screen.
import type { Page } from '@playwright/test';
import { expect, test, type MockBackend } from './fixtures/mock-cognito.ts';
import { sampleAdminUser, type AuditEntryDoc } from './fixtures/account-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll, signInAs } from './fixtures/screens.ts';

const TARGET = sampleAdminUser();

function auditEntries(): AuditEntryDoc[] {
  return [
    ['support.user.searched', '2026-12-10T09:00:00.000Z'],
    ['support.account.disabled', '2026-12-10T09:05:00.000Z'],
    ['admin.role.granted', '2026-12-11T10:00:00.000Z'],
  ].map(([action, at], index) => ({
    at: at ?? '',
    action: action ?? '',
    actorId: 'staff-1',
    actorRoles: ['admin'],
    targetType: 'user',
    targetId: TARGET.userId,
    reason: index === 0 ? null : `Reason number ${String(index)}`,
    correlationId: `corr-${String(index)}`,
  }));
}

/** Signs a staff member in (no MFA at sign-in), then turns MFA on for the following page loads. */
async function signInStaff(
  page: Page,
  backend: MockBackend,
  roles: ('support' | 'rules-editor' | 'admin')[],
  mfaEnabled = true,
): ReturnType<typeof signInAs> {
  return signInAs(page, backend, { email: 'staff@example.com', staffRoles: roles, mfaEnabled });
}

test.describe('[US-007] [FR-014] [FR-190] access to the back office', () => {
  test('[US-007] [FR-190] a non-staff account sees the 404 page and no admin call is made', async ({
    page,
    backend,
  }) => {
    const { api } = await signInAs(page, backend);
    for (const path of ['/admin', '/admin/users', '/admin/audit']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
      await expect(
        page.getByRole('navigation', { name: 'Administration', exact: true }),
      ).toHaveCount(0);
    }
    await expectNoAxeViolations(page);
    await expectNoHorizontalScroll(page);
    expect(api.calls.filter((c) => c.path.startsWith('/v1/admin/'))).toHaveLength(0);
  });

  test('[US-007] [FR-014] staff without two-factor authentication get guidance', async ({
    page,
    backend,
  }) => {
    const { api } = await signInStaff(page, backend, ['support'], false);
    await page.goto('/admin/users');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Two-factor authentication required' }),
    ).toBeVisible();
    await expect(
      page.getByText('Turn on two-factor authentication in your security settings'),
    ).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);
    expect(api.calls.filter((c) => c.path.startsWith('/v1/admin/'))).toHaveLength(0);

    await page.getByRole('link', { name: 'Go to security settings' }).click();
    await page.waitForURL('**/app/settings/security');
    await expect(page.getByRole('heading', { level: 1, name: 'Security' })).toBeVisible();
  });
});

test.describe('[US-065] [FR-191] [FR-192] support', () => {
  test('[US-065] [FR-191] exact-email search, then the user metadata', async ({
    page,
    backend,
  }) => {
    const { api } = await signInStaff(page, backend, ['support']);
    await page.goto('/admin');
    await page.waitForURL('**/admin/users');
    await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible();
    // A support member has no audit log, roles editor or rules page.
    const nav = page.getByRole('navigation', { name: 'Administration', exact: true });
    await expect(nav.getByRole('link', { name: 'Users' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Audit log' })).toHaveCount(0);
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);

    const search = page.getByLabel('Search for a user');
    await search.fill('not-an-email');
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByText('Enter a valid email address.').first()).toBeVisible();
    expect(api.calls.filter((c) => c.path === '/v1/admin/users/search')).toHaveLength(0);

    await search.fill('nobody@example.com');
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByText('No user found.')).toBeVisible();

    await search.fill('Claire@Example.com');
    await page.getByRole('button', { name: 'Search' }).click();
    await page.waitForURL(`**/admin/users/${TARGET.userId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Information' })).toBeVisible();
    await expect(page.getByText(TARGET.userId)).toBeVisible();
    await expect(page.getByText('2 pets, 5 documents, 1 imports')).toBeVisible();
    await expect(page.getByText('1 of 3 (2026-12)')).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Roles' })).toHaveCount(0);
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);
  });

  test('[US-065] [FR-192] actions ask for a reason; sensitive ones for an attestation', async ({
    page,
    backend,
  }) => {
    const { api } = await signInStaff(page, backend, ['support']);
    await page.goto(`/admin/users/${TARGET.userId}`);
    await expect(page.getByRole('heading', { level: 2, name: 'Actions' })).toBeVisible();

    // Disable: the reason is required.
    await page.getByRole('button', { name: 'Disable account' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm action: Disable account' });
    await expect(dialog).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await dialog.getByRole('button', { name: 'Confirm action' }).click();
    await expect(dialog.getByText('Enter a reason before confirming.')).toBeVisible();
    await dialog.getByLabel(/^Reason/).fill('User asked by phone');
    await dialog.getByRole('button', { name: 'Confirm action' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Action completed.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Re-enable account' })).toBeVisible();
    const disable = api.calls.find((c) => c.path.endsWith('/disable'));
    expect(disable?.body).toEqual({ reason: 'User asked by phone' });

    // Reset MFA: reason and attestation that the requester controls the e-mail address.
    await page.getByRole('button', { name: 'Reset two-factor authentication' }).click();
    const mfa = page.getByRole('dialog', {
      name: 'Confirm action: Reset two-factor authentication',
    });
    await mfa.getByLabel(/^Reason/).fill('Lost phone');
    await mfa.getByRole('button', { name: 'Confirm action' }).click();
    await expect(mfa.getByText('Confirm this statement to continue.')).toBeVisible();
    await mfa
      .getByRole('checkbox', {
        name: 'I verified that the requester controls the account email address.',
      })
      .check();
    await mfa.getByRole('button', { name: 'Confirm action' }).click();
    await expect(mfa).toBeHidden();
    expect(api.calls.find((c) => c.path.endsWith('/mfa-reset'))?.body).toEqual({
      reason: 'Lost phone',
      emailControlVerified: true,
    });

    // Cancel leaves everything untouched.
    await page.getByRole('button', { name: 'Delete account' }).click();
    const del = page.getByRole('dialog', { name: 'Confirm action: Delete account' });
    await expect(del).toBeVisible();
    await del.getByRole('button', { name: 'Cancel' }).click();
    await expect(del).toBeHidden();
    expect(api.calls.filter((c) => c.path.endsWith('/deletion'))).toHaveLength(0);
    await expectNoHorizontalScroll(page);
  });

  test('[US-065] [FR-195] an account deletion is scheduled with its attestation', async ({
    page,
    backend,
  }) => {
    await signInStaff(page, backend, ['support']);
    await page.goto(`/admin/users/${TARGET.userId}`);
    await page.getByRole('button', { name: 'Delete account' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm action: Delete account' });
    await dialog.getByLabel(/^Reason/).fill('GDPR request received by email');
    await dialog
      .getByRole('checkbox', { name: 'The request comes from the account email address.' })
      .check();
    await dialog.getByRole('button', { name: 'Confirm action' }).click();
    await expect(page.getByText('Account deletion scheduled.')).toBeVisible();
    await expect(
      page.getByText('No action is available for an account being deleted.'),
    ).toBeVisible();
    await expectNoAxeViolations(page);
  });
});

test.describe('[US-066] [FR-193] [FR-194] admin', () => {
  test('[US-066] [FR-193] an admin edits the roles of another account', async ({
    page,
    backend,
  }) => {
    const { api } = await signInStaff(page, backend, ['admin']);
    await page.goto(`/admin/users/${TARGET.userId}`);
    await expect(page.getByRole('heading', { level: 2, name: 'Roles' })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Administration', exact: true });
    await expect(nav.getByRole('link', { name: 'Audit log' })).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);

    await page.getByRole('checkbox', { name: 'Rules editor' }).check();
    await page.getByRole('button', { name: 'Save roles' }).click();
    await expect(page.getByText('Enter a reason before confirming.')).toBeVisible();
    await page
      .getByLabel(/^Reason/)
      .last()
      .fill('New content editor');
    await page.getByRole('button', { name: 'Save roles' }).click();
    await expect(page.getByText('Roles saved.')).toBeVisible();
    expect(api.calls.find((c) => c.method === 'PUT' && c.path.endsWith('/roles'))?.body).toEqual({
      roles: ['rules-editor'],
      reason: 'New content editor',
    });
  });

  test('[US-066] [FR-194] the audit log is filtered and paginated', async ({ page, backend }) => {
    const { api } = await signInStaff(page, backend, ['admin']);
    api.audit = auditEntries();
    await page.goto('/admin/audit');
    await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
    const table = page.getByRole('table', { name: 'Recorded actions, most recent first' });
    await expect(table.getByRole('row')).toHaveCount(3); // header + first page (2 rows)
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await expectNoHorizontalScroll(page);

    await page.getByRole('button', { name: 'Load more entries' }).click();
    await expect(table.getByRole('row')).toHaveCount(4);
    await expect(page.getByRole('button', { name: 'Load more entries' })).toHaveCount(0);

    await page.getByLabel('Action type').selectOption('support.account.disabled');
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await expect(table.getByRole('row')).toHaveCount(2);
    await expect(table).toContainText('Account disabled');
    expect(
      api.calls.some((c) => c.path.includes('/v1/admin/audit?action=support.account.disabled')),
    ).toBe(true);

    await page.getByRole('button', { name: 'Reset filters' }).click();
    await expect(table.getByRole('row')).toHaveCount(3);

    // A range over 31 days is refused before any request.
    const before = api.calls.length;
    await page.getByLabel('From', { exact: true }).fill('2026-01-01');
    await page.getByLabel('To', { exact: true }).fill('2026-12-01');
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await expect(page.getByText('The range cannot exceed 31 days.')).toBeVisible();
    expect(api.calls.length).toBe(before);
    await expectNoAxeViolations(page);
    await expectNoHorizontalScroll(page);
  });
});
