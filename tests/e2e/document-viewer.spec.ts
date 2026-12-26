// Document viewer and detail with mocked network [US-043] [FR-115] [FR-116] [FR-117] [FR-118] [FR-121] [FR-213]
// [NFR-022] [NFR-023] [NFR-024] (CL-07, CL-09, CL-10, CL-11): 3 pages with the page keys, the zoom steps by buttons and
// by the `+`, `-` and `0` keys (only while the focus is inside the viewer), the download link, the metadata edit with
// the conflict dialog and the unlink warning, the linked records, the delete confirmation, a delete left half done
// ("Deletion in progress" then "Try again") and expired page addresses. FR and EN, axe (WCAG 2.1 A/AA) at 320 px and
// desktop (project matrix). Synthetic data only.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import {
  addViewable,
  did,
  docItem,
  docView,
  installDocumentsApi,
  viewerUrls,
  type DocumentsApi,
} from './fixtures/documents-api.ts';
import { rid } from './fixtures/health-api.ts';
import { addPets, signInWithHealth } from './fixtures/health-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';
import { installStorageGate } from './fixtures/storage-gate.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

async function setup(
  page: Page,
  backend: Parameters<typeof signInWithHealth>[1],
  lang: Lang = 'en',
) {
  const session = await signInWithHealth(page, backend, lang);
  const docs = await installDocumentsApi(page);
  const gate = await installStorageGate(page);
  const [rex, miso] = addPets(session, 2);
  return { session, docs, gate, rex: rex?.petId ?? '', miso: miso?.petId ?? '' };
}

const TITLE = 'Ordonnance Amoxicilline';
const frame = (page: Page) => page.getByRole('region', { name: 'Document viewer' });
const pageText = (page: Page) => page.locator('.documents-viewer__page-text');

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const t = (key: string, params?: Record<string, string | number>): string =>
    tr(lang, 'documents', key, params);

  test.describe(`[US-043] viewer (${lang})`, () => {
    test(`[US-043] [FR-116] a 3-page document shows the first page with its alternative text, the details and the linked entries (${lang})`, async ({
      page,
      backend,
    }) => {
      const { docs, rex } = await setup(page, backend, lang);
      addViewable(docs, 1, {
        title: TITLE,
        petIds: [rex],
        notes: 'À donner pendant 7 jours',
        linkedRecords: [
          {
            petId: rex,
            recordId: rid(1),
            category: 'visit',
            date: '2026-11-14',
            title: 'Visite annuelle',
          },
        ],
      });
      await page.goto(`/app/documents/${did(1)}`);
      await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
      await expect(
        page.getByRole('img', {
          name: t('viewer.pdfPageAlt', { title: TITLE, page: 1, total: 3 }),
        }),
      ).toBeVisible();
      await expect(pageText(page)).toContainText('1');
      await expect(page.getByText('À donner pendant 7 jours')).toBeVisible();
      await expect(page.getByRole('link', { name: t('viewer.back') })).toHaveAttribute(
        'href',
        '/app/documents',
      );
      const open = page.getByRole('link', {
        name: t('links.openLabel', { title: 'Visite annuelle' }),
      });
      await expect(open).toHaveAttribute('href', `/app/pets/${rex}/records/${rid(1)}`);
      await checkPage(page);
    });

    test(`[US-043] [FR-118] the download, edit and delete buttons are labelled and the zoom group is announced (${lang})`, async ({
      page,
      backend,
    }) => {
      const { docs } = await setup(page, backend, lang);
      addViewable(docs, 1, { title: TITLE });
      await page.goto(`/app/documents/${did(1)}`);
      await expect(page.getByRole('button', { name: t('viewer.download') })).toBeVisible();
      await expect(page.getByRole('button', { name: t('edit.open') })).toBeVisible();
      await expect(page.getByRole('group', { name: t('zoom.label') })).toBeVisible();
      await expect(page.getByText(t('zoom.shortcutHint'))).toBeVisible();
      await expect(page.getByText(t('viewer.pageKeys'))).toBeVisible();
      await checkPage(page);
    });
  });
}

test.describe('[US-043] [FR-116] pages', () => {
  test('[US-043] [FR-116] the page buttons and the PageUp / PageDown keys move between the 3 pages and stop at the ends', async ({
    page,
    backend,
  }) => {
    const { docs, gate } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    await page.goto(`/app/documents/${did(1)}`);
    await expect(pageText(page)).toHaveText('Page 1 of 3');
    await expect(page.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(pageText(page)).toHaveText('Page 2 of 3');
    await expect(page.getByRole('img', { name: `${TITLE}, page 2 of 3` })).toHaveAttribute(
      'src',
      /page-1-2\.png/,
    );
    // The keys work while the focus is inside the viewer.
    await frame(page).focus();
    await page.keyboard.press('PageDown');
    await expect(pageText(page)).toHaveText('Page 3 of 3');
    await expect(page.getByRole('button', { name: 'Next page' })).toBeDisabled();
    await page.keyboard.press('PageDown');
    await expect(pageText(page)).toHaveText('Page 3 of 3');
    await page.keyboard.press('PageUp');
    await page.keyboard.press('PageUp');
    await expect(pageText(page)).toHaveText('Page 1 of 3');
    await page.keyboard.press('PageUp');
    await expect(pageText(page)).toHaveText('Page 1 of 3');
    expect(gate.gets.some((u) => u.includes('page-1-1.png'))).toBe(true);
    await checkPage(page);
  });

  test('[US-043] [FR-116] a one-image document has no page controls and an "image" alternative text', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    addViewable(docs, 2, { title: 'Photo du carnet', mime: 'image/jpeg', pages: 1 }, 1);
    docs.viewerUrls.set(did(2), viewerUrls(2, 1, { kind: 'image' }));
    await page.goto(`/app/documents/${did(2)}`);
    await expect(page.getByRole('img', { name: 'Document: Photo du carnet' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next page' })).toHaveCount(0);
    await checkPage(page);
  });

  test('[US-043] [FR-121] a page address S3 refuses (expired) is replaced by a fresh one from /view', async ({
    page,
    backend,
  }) => {
    const { docs, gate } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    const fresh = viewerUrls(1, 3, {
      pages: [1, 2, 3].map((n) => ({
        n,
        url: `https://truffe-pet-health-dev-documents-000000000000.s3.eu-west-1.amazonaws.com/page-1-${String(n)}.png?sig=b`,
        width: 800,
        height: 1100,
      })),
    });
    // The first answer carries addresses that have already expired; the next ones are fresh.
    const stale = viewerUrls(1, 3);
    let served = 0;
    docs.viewerUrls = new (class extends Map<string, unknown> {
      override get(key: string): unknown {
        if (key !== did(1)) return undefined;
        served += 1;
        return served === 1 ? stale : fresh;
      }
      override has(key: string): boolean {
        return key === did(1);
      }
    })();
    gate.expired.add('sig=a');
    await page.goto(`/app/documents/${did(1)}`);
    await expect(page.getByRole('img', { name: `${TITLE}, page 1 of 3` })).toHaveAttribute(
      'src',
      /sig=b/,
    );
    expect(docs.calls.filter((c) => c.path.endsWith('/view')).length).toBeGreaterThanOrEqual(2);
    expect(gate.gets.some((u) => u.includes('sig=a'))).toBe(true);
    await expect(page.getByText('This page could not be loaded. Try again.')).toHaveCount(0);
  });

  test('[US-043] [FR-121] an unknown document says it no longer exists', async ({
    page,
    backend,
  }) => {
    await setup(page, backend);
    await page.goto(`/app/documents/${did(9)}`);
    await expect(page.getByText('This document no longer exists.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to documents' })).toBeVisible();
    await checkPage(page);
  });

  test('[US-043] [FR-116] a document still being checked offers no viewer', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    docs.views.set(did(3), docView(3, { title: 'En cours', status: 'processing' }));
    docs.documents.set(did(3), docItem(3, { title: 'En cours', status: 'processing' }));
    await page.goto(`/app/documents/${did(3)}`);
    await expect(
      page.getByText('This document is not available yet: it is being checked.'),
    ).toBeVisible();
    await expect(page.getByRole('region', { name: 'Document viewer' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Download original' })).toHaveCount(0);
  });
});

test.describe('[US-043] [FR-118] zoom', () => {
  test('[US-043] [FR-118] the zoom buttons step through 100, 150, 200 and 300 % by CSS classes and stop at the ends', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    await page.goto(`/app/documents/${did(1)}`);
    const zoomIn = page.getByRole('button', { name: 'Zoom in' });
    const zoomOut = page.getByRole('button', { name: 'Zoom out' });
    const reset = page.getByRole('button', { name: 'Reset' });
    const level = page.locator('.ui-zoom-controls__level');
    await expect(page.locator('.ui-zoom--100')).toHaveCount(1);
    await expect(zoomOut).toBeDisabled();
    await expect(reset).toBeDisabled();
    for (const [step, text] of [
      [150, '150'],
      [200, '200'],
      [300, '300'],
    ] as const) {
      await zoomIn.click();
      await expect(page.locator(`.ui-zoom--${String(step)}`)).toHaveCount(1);
      await expect(level).toContainText(text);
    }
    await expect(zoomIn).toBeDisabled();
    await expectNoHorizontalScroll(page);
    await zoomOut.click();
    await expect(page.locator('.ui-zoom--200')).toHaveCount(1);
    await reset.click();
    await expect(page.locator('.ui-zoom--100')).toHaveCount(1);
    await expect(level).toContainText('100');
    await expectNoAxeViolations(page, { pageStaysInUse: true });
  });

  test('[US-043] [FR-118] the keys + - 0 zoom while the focus is inside the viewer group', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    await page.goto(`/app/documents/${did(1)}`);
    const level = page.locator('.ui-zoom-controls__level');
    await frame(page).focus();
    await page.keyboard.press('+');
    await expect(page.locator('.ui-zoom--150')).toHaveCount(1);
    await page.keyboard.press('+');
    await expect(page.locator('.ui-zoom--200')).toHaveCount(1);
    await expect(level).toContainText('200');
    await page.keyboard.press('-');
    await expect(page.locator('.ui-zoom--150')).toHaveCount(1);
    await page.keyboard.press('+');
    await page.keyboard.press('+');
    await expect(page.locator('.ui-zoom--300')).toHaveCount(1);
    // Past the last step nothing changes; 0 goes back to 100 %.
    await page.keyboard.press('+');
    await expect(page.locator('.ui-zoom--300')).toHaveCount(1);
    await page.keyboard.press('0');
    await expect(page.locator('.ui-zoom--100')).toHaveCount(1);
    // "-" at 100 % stays at 100 %.
    await page.keyboard.press('-');
    await expect(page.locator('.ui-zoom--100')).toHaveCount(1);
    // "=" (the unshifted + key) also zooms in.
    await page.keyboard.press('=');
    await expect(page.locator('.ui-zoom--150')).toHaveCount(1);
  });

  test('[US-043] [FR-118] the keys also work when a zoom button has the focus, and not outside the viewer (WCAG 2.1.4)', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    await page.goto(`/app/documents/${did(1)}`);
    // Focus on a button of the viewer group.
    await page.getByRole('button', { name: 'Zoom in' }).focus();
    await page.keyboard.press('+');
    await expect(page.locator('.ui-zoom--150')).toHaveCount(1);
    await page.keyboard.press('0');
    await expect(page.locator('.ui-zoom--100')).toHaveCount(1);
    // Focus on "Download original", outside the group: the keys do nothing.
    await page.getByRole('button', { name: 'Download original' }).focus();
    await page.keyboard.press('+');
    await page.keyboard.press('PageDown');
    await expect(page.locator('.ui-zoom--100')).toHaveCount(1);
    await expect(pageText(page)).toHaveText('Page 1 of 3');
    // Same on the page body.
    await page.locator('h1').click();
    await page.keyboard.press('+');
    await expect(page.locator('.ui-zoom--100')).toHaveCount(1);
  });
});

test.describe('[US-043] [FR-116] download', () => {
  test('[US-043] [FR-116] "Download original" asks for a fresh address and starts the download', async ({
    page,
    backend,
    browserName,
  }) => {
    const { docs, gate } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    await page.goto(`/app/documents/${did(1)}`);
    // WebKit does not emit the `download` event for an attachment answered by `route.fulfill`: there, the request
    // of the original is the observable proof that the download started.
    const download = browserName === 'webkit' ? null : page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download original' }).click();
    if (download) expect((await download).suggestedFilename()).toBe('document.pdf');
    else await expect.poll(() => gate.gets.some((u) => u.includes('/orig-1.pdf'))).toBe(true);
    expect(docs.calls.some((c) => c.path === `/v1/documents/${did(1)}/download`)).toBe(true);
    expect(gate.gets.some((u) => u.includes('/orig-1.pdf'))).toBe(true);
  });

  test('[US-043] [FR-116] a download that cannot start says so and keeps the page', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    docs.downloads.delete(did(1));
    await page.goto(`/app/documents/${did(1)}`);
    await page.getByRole('button', { name: 'Download original' }).click();
    await expect(page.getByText('The download could not start. Try again.')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
  });
});

function patchAnswers(docs: DocumentsApi, current: Record<string, unknown>): void {
  let attempts = 0;
  docs.onWrite = (w) => {
    if (w.method !== 'PATCH') return undefined;
    attempts += 1;
    return attempts === 1
      ? {
          status: 409,
          body: { code: 'VERSION_CONFLICT', message: 'errors.conflict', details: { current } },
        }
      : { status: 200, body: { ...current, ...w.body, version: Number(current.version) + 1 } };
  };
}

test.describe('[US-043] [FR-115] [FR-213] metadata edit', () => {
  test('[US-043] [FR-115] editing the title sends only that field with If-Match and shows "Document saved."', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    docs.onWrite = (w) =>
      w.method === 'PATCH'
        ? { status: 200, body: { ...docView(1, { title: 'Ordonnance corrigée' }), version: 3 } }
        : undefined;
    await page.goto(`/app/documents/${did(1)}`);
    await page.getByRole('button', { name: 'Edit details' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Edit document' })).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await page.locator('.documents-edit').getByLabel('Title').fill('Ordonnance corrigée');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Document saved.')).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Ordonnance corrigée' }),
    ).toBeVisible();
    expect(docs.writes).toHaveLength(1);
    expect(docs.writes[0]?.body).toEqual({ title: 'Ordonnance corrigée' });
    expect(docs.writes[0]?.headers['if-match']).toContain('2');
    await expect(page.getByRole('button', { name: 'Edit details' })).toBeFocused();
  });

  test('[US-043] [FR-115] an empty title and a future date are refused on the fields, with no request', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    await page.goto(`/app/documents/${did(1)}`);
    await page.getByRole('button', { name: 'Edit details' }).click();
    const form = page.locator('.documents-edit');
    await form.getByLabel('Title').fill('   ');
    await form.getByLabel('Document date').fill('2099-01-01');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(form.getByText('Enter a title.')).toBeVisible();
    await expect(form.locator('.ui-field__error')).toHaveCount(2);
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    expect(docs.writes).toEqual([]);
  });

  test('[US-043] [FR-213] a 409 opens the conflict dialog and Overwrite resends with the current version', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    const current = { ...docView(1, { title: 'Changé ailleurs' }), version: 5 };
    patchAnswers(docs, current);
    await page.goto(`/app/documents/${did(1)}`);
    await page.getByRole('button', { name: 'Edit details' }).click();
    await page.locator('.documents-edit').getByLabel('Title').fill('Ma version');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'This record changed on another device' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'Ma version' })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'Changé ailleurs' })).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await dialog.getByRole('button', { name: 'Overwrite' }).click();
    await expect(page.getByText('Document saved.')).toBeVisible();
    expect(docs.writes).toHaveLength(2);
    expect(docs.writes[1]?.headers['if-match']).toContain('5');
    expect(docs.writes[1]?.body).toEqual({ title: 'Ma version' });
  });

  test('[US-043] [FR-213] "Reload" in the conflict dialog drops my changes and shows the current document', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    const current = { ...docView(1, { title: 'Changé ailleurs' }), version: 5 };
    patchAnswers(docs, current);
    await page.goto(`/app/documents/${did(1)}`);
    await page.getByRole('button', { name: 'Edit details' }).click();
    await page.locator('.documents-edit').getByLabel('Title').fill('Ma version');
    // The 409 makes the page refetch the document: it now serves the other device's version.
    docs.views.set(did(1), current);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'This record changed on another device' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Reload' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Changé ailleurs' })).toBeVisible();
    await expect(page.locator('.documents-edit')).toHaveCount(0);
    expect(docs.writes).toHaveLength(1);
  });

  test('[US-043] [FR-117] removing a pet warns that its linked entries will be unlinked and sends the new pets', async ({
    page,
    backend,
  }) => {
    const { docs, rex, miso } = await setup(page, backend);
    addViewable(docs, 1, {
      title: TITLE,
      petIds: [rex, miso],
      linkedRecords: [
        {
          petId: rex,
          recordId: rid(1),
          category: 'visit',
          date: '2026-11-14',
          title: 'Visite annuelle',
        },
      ],
    });
    docs.onWrite = (w) =>
      w.method === 'PATCH'
        ? { status: 200, body: { ...docView(1, { petIds: [miso] }), version: 3 } }
        : undefined;
    await page.goto(`/app/documents/${did(1)}`);
    await page.getByRole('button', { name: 'Edit details' }).click();
    await page.locator('.documents-edit').getByRole('checkbox', { name: 'Rex' }).uncheck();
    await expect(
      page.getByText(
        'Removing a pet unlinks its health record entries from this document: 1 entry will be unlinked.',
      ),
    ).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Document saved.')).toBeVisible();
    expect(docs.writes[0]?.body).toEqual({ petIds: [miso] });
  });
});

test.describe('[US-043] [FR-118] delete', () => {
  test('[US-043] [FR-118] Delete asks first (focus on "Keep document"); Cancel deletes nothing, confirm deletes and returns to the vault', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    docs.onWrite = (w) => {
      if (w.method !== 'DELETE') return undefined;
      docs.documents.delete(did(1));
      return { status: 204 };
    };
    await page.goto(`/app/documents/${did(1)}`);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete this document?' });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText(
        `“${TITLE}” will be permanently deleted. Health record entries linked to it keep all their data.`,
      ),
    ).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Keep document' })).toBeFocused();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await dialog.getByRole('button', { name: 'Keep document' }).click();
    await expect(dialog).toBeHidden();
    expect(docs.writes).toEqual([]);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete document' }).click();
    await expect(page).toHaveURL(/\/app\/documents$/);
    await expect(page.getByRole('heading', { level: 2, name: 'No documents yet' })).toBeVisible();
    expect(docs.writes).toHaveLength(1);
    expect(docs.writes[0]?.path).toBe(`/v1/documents/${did(1)}`);
    expect(docs.writes[0]?.headers['if-match']).toContain('2');
  });

  test('[US-043] [FR-118] a delete cut by a 503 leaves "Deletion in progress"; "Try again" resumes it without If-Match', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    addViewable(docs, 1, { title: TITLE });
    let attempts = 0;
    docs.onWrite = (w) => {
      if (w.method !== 'DELETE') return undefined;
      attempts += 1;
      if (attempts === 1) {
        // The service started the delete: the document is now `deleting`.
        docs.views.set(did(1), docView(1, { title: TITLE, status: 'deleting' }));
        return {
          status: 503,
          body: { code: 'SERVICE_UNAVAILABLE', message: 'errors.serviceUnavailable' },
        };
      }
      docs.documents.delete(did(1));
      return { status: 204 };
    };
    await page.goto(`/app/documents/${did(1)}`);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete document' }).click();
    const alert = page.getByRole('status').filter({ hasText: 'Deletion in progress' });
    await expect(alert).toBeVisible();
    await expect(alert.getByText('The deletion of this document is not finished.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Document viewer' })).toHaveCount(0);
    await alert.getByRole('button', { name: 'Try again' }).click();
    await expect(page).toHaveURL(/\/app\/documents$/);
    expect(docs.writes).toHaveLength(2);
    expect(docs.writes[0]?.headers['if-match']).toContain('2');
    expect(docs.writes[1]?.headers['if-match']).toBeUndefined();
  });
});
