// Documents vault with mocked network [US-042] [FR-114] [FR-115] [FR-119] [FR-120] [NFR-022] [NFR-023] [NFR-024]
// (CL-02, CL-04, CL-06, CL-08, CL-11): the list with filters in the URL, the empty and "no match" states, statuses and
// rejection reasons, the upload dialog (limits refused before any request, per-file progress, "Checking the file",
// rejection reasons, quota refusal with the usage shown, the 3-minute stop), the pet profile section and the two new
// nav links. FR and EN, axe (WCAG 2.1 A/AA) at 320 px and desktop (project matrix). Synthetic data only.
import type { Locator, Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { acceptUploads, did, docItem, installDocumentsApi } from './fixtures/documents-api.ts';
import { addPets, signInWithHealth } from './fixtures/health-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { makePng } from './fixtures/pets-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';
import { installStorageGate } from './fixtures/storage-gate.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

const MB = 1_048_576;

async function setup(
  page: Page,
  backend: Parameters<typeof signInWithHealth>[1],
  lang: Lang = 'en',
) {
  const session = await signInWithHealth(page, backend, lang);
  const docs = await installDocumentsApi(page);
  const gate = await installStorageGate(page);
  return { session, docs, gate };
}

/** Requests that must never happen while the limits are refused on the client. */
function watchUploads(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.includes('/v1/documents/uploads') || url.includes('.s3.')) {
      if (request.method() === 'POST') seen.push(url);
    }
  });
  return seen;
}

const pdf = (name: string, size = 64): { name: string; mimeType: string; buffer: Buffer } => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.concat([Buffer.from('%PDF-1.4 '), Buffer.alloc(Math.max(size - 9, 0), 0x20)]),
});

const files = (scope: Page | Locator) => scope.getByTestId('filepicker-files');

async function openDialog(page: Page, lang: Lang = 'en') {
  await page
    .locator('.documents-page__add')
    .getByRole('button', { name: tr(lang, 'documents', 'upload.open') })
    .click();
  const dialog = page.getByRole('dialog', { name: tr(lang, 'documents', 'upload.title') });
  await expect(dialog).toBeVisible();
  return dialog;
}

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const t = (key: string, params?: Record<string, string | number>): string =>
    tr(lang, 'documents', key, params);

  test.describe(`[US-042] vault (${lang})`, () => {
    test(`[US-042] [FR-114] [FR-120] the vault lists the documents with type, date, pets and the storage used (${lang})`, async ({
      page,
      backend,
    }) => {
      const { session, docs } = await setup(page, backend, lang);
      const [rex] = addPets(session, 1);
      docs.documents.set(
        did(1),
        docItem(1, { title: 'Ordonnance Amoxicilline', petIds: [rex?.petId] }),
      );
      docs.documents.set(
        did(2),
        docItem(2, {
          title: 'Contrat assurance',
          docType: 'insurance_certificate',
          docDate: undefined,
        }),
      );
      docs.documents.set(did(3), docItem(3, { title: 'Facture octobre', docType: 'invoice' }));
      docs.usage = { usedBytes: 5 * MB, quotaBytes: 500 * MB };
      await page.goto('/app/documents');
      await expect(page.getByRole('heading', { level: 1, name: t('title') })).toBeVisible();
      const cards = page.locator('li.documents-card');
      await expect(cards).toHaveCount(3);
      await expect(cards.nth(0).locator('.documents-card__pets')).toContainText('Rex');
      await expect(cards.nth(0).locator('.documents-card__meta')).toContainText(
        t('type.prescription'),
      );
      await expect(cards.nth(1).locator('.documents-card__pets')).toHaveText(t('accountLevel'));
      await expect(cards.nth(0).getByRole('link')).toHaveAttribute(
        'href',
        `/app/documents/${did(1)}`,
      );
      await expect(page.locator('.ui-usage__value')).toHaveText(/^5\D.*500/);
      await expect(page.locator('.ui-usage')).toHaveAttribute('data-level', 'ok');
      await expect(page.getByRole('status').filter({ hasText: '3' }).first()).toBeVisible();
      await checkPage(page);
    });

    test(`[US-042] [FR-114] nothing stored: the empty state offers to add documents (${lang})`, async ({
      page,
      backend,
    }) => {
      await setup(page, backend, lang);
      await page.goto('/app/documents');
      await expect(
        page.getByRole('heading', { level: 2, name: t('empty.all.title') }),
      ).toBeVisible();
      await expect(
        page.locator('.documents-empty').getByRole('button', { name: t('upload.open') }),
      ).toBeVisible();
      await checkPage(page);
    });

    test(`[US-042] [FR-119] the upload dialog opens focus-trapped and passes axe (${lang})`, async ({
      page,
      backend,
    }) => {
      await setup(page, backend, lang);
      await page.goto('/app/documents');
      const dialog = await openDialog(page, lang);
      await expect(dialog.getByText(t('limits.formats'))).toBeVisible();
      await checkPage(page);
      // With files chosen the form shows one title per file and the shared fields.
      await files(dialog).setInputFiles([pdf('ordonnance.pdf')]);
      await expect(dialog.getByRole('textbox', { name: /ordonnance\.pdf/ })).toHaveValue(
        'ordonnance',
      );
      await checkPage(page);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    });
  });
}

test.describe('[US-042] [FR-114] filters and states', () => {
  test('[US-042] [FR-114] a type chip filters the list, the URL keeps it and "Clear filters" resets', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    docs.documents.set(did(1), docItem(1, { title: 'Ordonnance' }));
    docs.documents.set(did(2), docItem(2, { title: 'Facture', docType: 'invoice' }));
    docs.documents.set(did(3), docItem(3, { title: 'Analyse', docType: 'lab_result' }));
    docs.listResponder = (url) => {
      if (url.searchParams.get('ids')) return undefined;
      const types = (url.searchParams.get('types') ?? '').split(',').filter(Boolean);
      return {
        items: [...docs.documents.values()].filter(
          (d) => types.length === 0 || types.includes(String(d.docType)),
        ),
      };
    };
    await page.goto('/app/documents');
    await expect(page.locator('li.documents-card')).toHaveCount(3);
    const chips = page.getByRole('group', { name: 'Types' });
    await chips.getByRole('button', { name: 'Invoice' }).click();
    await expect(chips.getByRole('button', { name: 'Invoice' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page).toHaveURL(/types=invoice/);
    await expect(page.locator('li.documents-card')).toHaveCount(1);
    await expect(page.locator('li.documents-card').first()).toContainText('Facture');
    await chips.getByRole('button', { name: 'Lab result' }).click();
    await expect(page.locator('li.documents-card')).toHaveCount(2);
    // The filter survives a reload (it is read back from the URL).
    await page.reload();
    await expect(page.locator('li.documents-card')).toHaveCount(2);
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.locator('li.documents-card')).toHaveCount(3);
    await expect(page).not.toHaveURL(/types=/);
  });

  test('[US-042] [FR-114] the pet filter sends petId, titles the page and an empty result says "No results"', async ({
    page,
    backend,
  }) => {
    const { session, docs } = await setup(page, backend);
    const [rex, miso] = addPets(session, 2);
    docs.documents.set(did(1), docItem(1, { title: 'Ordonnance Rex', petIds: [rex?.petId] }));
    docs.documents.set(did(2), docItem(2, { title: 'Carnet Miso', petIds: [miso?.petId] }));
    docs.listResponder = (url) => {
      if (url.searchParams.get('ids')) return undefined;
      const pet = url.searchParams.get('petId');
      return {
        items: [...docs.documents.values()].filter(
          (d) => !pet || (d.petIds as string[]).includes(pet),
        ),
      };
    };
    await page.goto('/app/documents');
    await expect(page.locator('li.documents-card')).toHaveCount(2);
    await page.getByLabel('Pet', { exact: true }).selectOption({ label: 'Miso' });
    await expect(page).toHaveURL(new RegExp(`pet=${miso?.petId}`));
    await expect(page.getByRole('heading', { level: 1, name: 'Miso’s documents' })).toBeVisible();
    await expect(page.locator('li.documents-card')).toHaveCount(1);
    expect(docs.calls.some((c) => c.path.includes(`petId=${miso?.petId}`))).toBe(true);
    // A type with no document for this pet: "No results".
    docs.documents.delete(did(2));
    await page
      .getByRole('group', { name: 'Types' })
      .getByRole('button', { name: 'Invoice' })
      .click();
    await expect(page.getByRole('heading', { level: 2, name: 'No results' })).toBeVisible();
    await expect(page.getByText('No document matches these filters.')).toBeVisible();
    await checkPage(page);
    await page.locator('.documents-empty').getByRole('button', { name: 'Clear filters' }).click();
    await expect(page).not.toHaveURL(/pet=/);
  });

  test('[US-042] [FR-114] "Show more" loads the next page through the cursor', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    docs.listResponder = (url) => {
      if (url.searchParams.get('ids')) return undefined;
      return url.searchParams.get('cursor') === 'c2'
        ? { items: [docItem(3, { title: 'Troisième' })] }
        : {
            items: [docItem(1, { title: 'Premier' }), docItem(2, { title: 'Deuxième' })],
            nextCursor: 'c2',
          };
    };
    await page.goto('/app/documents');
    await expect(page.locator('li.documents-card')).toHaveCount(2);
    await page.getByRole('button', { name: 'Show more' }).click();
    await expect(page.locator('li.documents-card')).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);
    expect(docs.calls.some((c) => c.path.includes('cursor=c2'))).toBe(true);
  });

  test('[US-042] [FR-120] a storage nearly full or full is said in words next to the meter', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    docs.documents.set(did(1), docItem(1));
    docs.usage = { usedBytes: 450 * MB, quotaBytes: 500 * MB };
    await page.goto('/app/documents');
    await expect(page.locator('.ui-usage')).toHaveAttribute('data-level', 'high');
    await expect(
      page.getByText('Your storage is almost full. Delete documents to free up space.'),
    ).toBeVisible();
    await checkPage(page);
    docs.usage = { usedBytes: 500 * MB, quotaBytes: 500 * MB };
    await page.reload();
    await expect(page.locator('.ui-usage')).toHaveAttribute('data-level', 'full');
    await expect(
      page.getByText('Your storage is full. Delete documents to add more.'),
    ).toBeVisible();
    await checkPage(page);
  });

  test('[US-042] [FR-119] [FR-120] checking, rejected and deleting documents show their status; "Checking" ends by itself', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    docs.documents.set(
      did(1),
      docItem(1, { title: 'En cours', status: 'processing', thumbUrl: undefined }),
    );
    docs.documents.set(
      did(2),
      docItem(2, { title: 'Infecté', status: 'rejected', reason: 'infected', thumbUrl: undefined }),
    );
    docs.documents.set(
      did(3),
      docItem(3, { title: 'Supprimé', status: 'deleting', thumbUrl: undefined }),
    );
    docs.documents.set(did(4), docItem(4, { title: 'Prêt' }));
    await page.goto('/app/documents');
    const cards = page.locator('li.documents-card');
    await expect(cards).toHaveCount(4);
    // Only an available document opens the viewer.
    await expect(cards.nth(0).getByRole('link')).toHaveCount(0);
    await expect(cards.nth(0)).toContainText('Checking the file');
    await expect(cards.nth(1)).toContainText('Rejected');
    await expect(cards.nth(1)).toContainText('This file contains a virus and was deleted');
    await expect(cards.nth(1)).toContainText('This file will be removed automatically in 7 days.');
    await expect(cards.nth(2)).toContainText('Deletion in progress');
    await expect(cards.nth(3).getByRole('link')).toHaveCount(1);
    await checkPage(page);
    // The checking document is polled by id and the list refreshes once it is settled.
    docs.documents.set(did(1), docItem(1, { title: 'En cours' }));
    await expect(cards.nth(0).getByRole('link')).toHaveCount(1, { timeout: 20_000 });
    expect(docs.calls.some((c) => c.path.includes(`ids=${did(1)}`))).toBe(true);
  });

  test('[US-042] [FR-119] "Upload again" on a rejected document reopens the dialog with its type; "Remove from the list" deletes it', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    docs.documents.set(
      did(2),
      docItem(2, {
        title: 'Scan flou',
        docType: 'invoice',
        status: 'rejected',
        reason: 'corrupted',
        version: 3,
        thumbUrl: undefined,
      }),
    );
    docs.onWrite = (w) => (w.method === 'DELETE' ? { status: 204 } : undefined);
    await page.goto('/app/documents');
    await expect(page.getByText('This file is damaged and cannot be read')).toBeVisible();
    await page.getByRole('button', { name: 'Upload again' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add documents' });
    await expect(dialog.getByLabel('Document type')).toHaveValue('invoice');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    docs.documents.delete(did(2));
    await page.getByRole('button', { name: 'Remove from the list' }).click();
    await expect(page.locator('li.documents-card')).toHaveCount(0);
    expect(docs.writes).toHaveLength(1);
    expect(docs.writes[0]?.path).toBe(`/v1/documents/${did(2)}`);
    expect(docs.writes[0]?.headers['if-match']).toContain('3');
  });

  test('[US-042] [FR-120] a document in "Deletion in progress" retries the delete without If-Match; a 503 says so', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    docs.documents.set(
      did(3),
      docItem(3, { title: 'Supprimé', status: 'deleting', thumbUrl: undefined }),
    );
    let attempts = 0;
    docs.onWrite = (w) => {
      if (w.method !== 'DELETE') return undefined;
      attempts += 1;
      return attempts === 1
        ? {
            status: 503,
            body: { code: 'SERVICE_UNAVAILABLE', message: 'errors.serviceUnavailable' },
          }
        : { status: 204 };
    };
    await page.goto('/app/documents');
    const retry = page.getByRole('button', { name: 'Try again' });
    await retry.click();
    await expect(page.locator('li.documents-card').getByRole('alert')).toContainText(
      'The deletion of this document is not finished.',
    );
    docs.documents.delete(did(3));
    await retry.click();
    await expect(page.locator('li.documents-card')).toHaveCount(0);
    expect(docs.writes).toHaveLength(2);
    expect(docs.writes[0]?.headers['if-match']).toBeUndefined();
    expect(docs.writes[1]?.headers['if-match']).toBeUndefined();
  });
});

test.describe('[US-042] [FR-114] [FR-119] [FR-120] upload dialog', () => {
  test('[US-042] [FR-114] limits are refused before any request: 11 files, 11 MB, empty and unsupported files', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    const posts = watchUploads(page);
    await page.goto('/app/documents');
    const dialog = await openDialog(page);
    await expect(dialog.getByText('Maximum 10 MB per file')).toBeVisible();
    // 11 files: the whole selection is refused (CL-02).
    await files(dialog).setInputFiles(
      Array.from({ length: 11 }, (_v, i) => pdf(`scan-${String(i)}.pdf`)),
    );
    await expect(dialog.getByRole('alert')).toContainText(
      'You can upload 10 files at once at most.',
    );
    await expect(dialog.getByText('selected')).toHaveCount(0);
    // An 11 MB file.
    await files(dialog).setInputFiles([
      { name: 'big.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(11 * MB, 0x20) },
    ]);
    await expect(dialog.getByRole('alert')).toContainText('“big.pdf” is larger than 10 MB.');
    // An empty file.
    await files(dialog).setInputFiles([
      { name: 'empty.png', mimeType: 'image/png', buffer: Buffer.alloc(0) },
    ]);
    await expect(dialog.getByRole('alert')).toContainText('“empty.png” is empty.');
    // A type that is not accepted.
    await files(dialog).setInputFiles([
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
    ]);
    await expect(dialog.getByRole('alert')).toContainText('“notes.txt”: file type not accepted.');
    await expect(dialog.getByRole('textbox', { name: /notes\.txt/ })).toHaveCount(0);
    // Submitting with no file says so on the field.
    await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(dialog.getByText('Choose at least one file.').first()).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    expect(posts).toEqual([]);
    expect(docs.writes).toEqual([]);
  });

  test('[US-042] [FR-114] the French limit texts name the file and the 10 Mo cap', async ({
    page,
    backend,
  }) => {
    await setup(page, backend, 'fr');
    const posts = watchUploads(page);
    await page.goto('/app/documents');
    const dialog = await openDialog(page, 'fr');
    await files(dialog).setInputFiles([
      { name: 'vide.png', mimeType: 'image/png', buffer: Buffer.alloc(0) },
    ]);
    await expect(dialog.getByRole('alert')).toContainText(
      tr('fr', 'documents', 'limits.emptyFile', { name: 'vide.png' }),
    );
    await files(dialog).setInputFiles([
      { name: 'gros.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(11 * MB, 0x20) },
    ]);
    await expect(dialog.getByRole('alert')).toContainText(/gros.pdf.{1,3}dépasse.10.Mo/);
    expect(posts).toEqual([]);
  });

  test('[US-042] [FR-114] [FR-119] upload: titles from file names, shared fields, per-file progress, "Checking the file", then ready', async ({
    page,
    backend,
  }) => {
    const { session, docs, gate } = await setup(page, backend);
    const [rex] = addPets(session, 1);
    const harness = acceptUploads(docs);
    await page.goto('/app/documents');
    const dialog = await openDialog(page);
    const png = makePng(8, 8);
    await files(dialog).setInputFiles([
      pdf('ordonnance-rex.pdf', 200),
      { name: 'facture.PNG', mimeType: 'image/png', buffer: png },
    ]);
    await expect(dialog.getByText('2 files selected')).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: /ordonnance-rex\.pdf/ })).toHaveValue(
      'ordonnance-rex',
    );
    await expect(dialog.getByRole('textbox', { name: /facture\.PNG/ })).toHaveValue('facture');
    await dialog.getByRole('textbox', { name: /facture\.PNG/ }).fill('Facture vétérinaire');
    // The type is required.
    await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(dialog.getByText('Choose a document type.').first()).toBeVisible();
    await dialog.getByLabel('Document type').selectOption('prescription');
    await dialog.getByLabel('Document date').fill('2026-11-02');
    await dialog.getByRole('checkbox', { name: 'Rex' }).check();
    await dialog.getByLabel('Notes').fill('Pour la pharmacie');
    gate.hold();
    await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
    // Held on S3: each file shows "Uploading" with a progress bar, nothing is "Checking" yet.
    const rows = dialog.locator('.ui-progress-list__item');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('ordonnance-rex.pdf');
    await expect(rows.nth(0)).toContainText('Uploading');
    await expect(rows.nth(0).locator('progress')).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    expect(gate.posts).toHaveLength(0);
    gate.release();
    await expect(rows.nth(0)).toContainText('Checking the file');
    await expect(rows.nth(1)).toContainText('Checking the file');
    await expect(dialog.getByText('Each file is checked before it can be viewed.')).toBeVisible();
    expect(gate.posts).toHaveLength(2);
    // The manifest: exact sizes, titles, shared fields; one Idempotency-Key.
    expect(docs.writes[0]?.headers['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(harness.manifests[0]).toEqual({
      files: [
        {
          mime: 'application/pdf',
          sizeBytes: 200,
          title: 'ordonnance-rex',
          docType: 'prescription',
          docDate: '2026-11-02',
          petIds: [rex?.petId],
          notes: 'Pour la pharmacie',
        },
        {
          mime: 'image/png',
          sizeBytes: png.length,
          title: 'Facture vétérinaire',
          docType: 'prescription',
          docDate: '2026-11-02',
          petIds: [rex?.petId],
          notes: 'Pour la pharmacie',
        },
      ],
    });
    // The status is polled by id; once checked, the files are ready.
    for (const id of harness.created) harness.settle(id, 'available');
    await expect(dialog.getByText('2 documents uploaded.')).toBeVisible({ timeout: 20_000 });
    await expect(rows.nth(0)).toContainText('Available');
    expect(docs.calls.some((c) => c.path.includes('ids='))).toBe(true);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('li.documents-card')).toHaveCount(2);
  });

  test('[US-042] [FR-119] a rejected file shows its reason in the dialog and "Upload again" brings back only that file', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    const harness = acceptUploads(docs);
    await page.goto('/app/documents');
    const dialog = await openDialog(page);
    await files(dialog).setInputFiles([pdf('bon.pdf'), pdf('virus.pdf')]);
    await dialog.getByLabel('Document type').selectOption('other');
    await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
    const rows = dialog.locator('.ui-progress-list__item');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Checking the file');
    harness.settle(harness.created[0] ?? '', 'available');
    harness.settle(harness.created[1] ?? '', 'rejected', 'infected');
    await expect(rows.nth(1)).toContainText('Rejected', { timeout: 20_000 });
    await expect(rows.nth(1)).toContainText('This file contains a virus and was deleted');
    await expect(rows.nth(0)).toContainText('Available');
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await dialog.getByRole('button', { name: 'Upload again' }).click();
    await expect(dialog.getByText('1 file selected')).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: /virus\.pdf/ })).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: /bon\.pdf/ })).toHaveCount(0);
  });

  test('[US-042] [FR-120] not enough space: refused before any request, with the usage shown', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    const posts = watchUploads(page);
    docs.usage = { usedBytes: 499 * MB, quotaBytes: 500 * MB };
    await page.goto('/app/documents');
    const dialog = await openDialog(page);
    await files(dialog).setInputFiles([
      { name: 'gros.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(3 * MB, 0x20) },
    ]);
    await dialog.getByLabel('Document type').selectOption('invoice');
    await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText(
      'Not enough space: 499 MB used of 500 MB, 3 MB to add.',
    );
    expect(posts).toEqual([]);
    await expectNoAxeViolations(page, { pageStaysInUse: true });
  });

  test('[US-042] [FR-120] a quota refusal from the service shows the figures it returns', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    docs.usage = { usedBytes: 100 * MB, quotaBytes: 500 * MB };
    docs.onWrite = (w) =>
      w.method === 'POST' && w.path === '/v1/documents/uploads'
        ? {
            status: 409,
            body: {
              code: 'LIMIT_REACHED',
              message: 'errors.limitReached',
              details: {
                limit: 'storage_quota',
                usedBytes: 100 * MB,
                quotaBytes: 500 * MB,
                requestedBytes: 450 * MB,
              },
            },
          }
        : undefined;
    await page.goto('/app/documents');
    const dialog = await openDialog(page);
    await files(dialog).setInputFiles([pdf('scan.pdf', 2048)]);
    await dialog.getByLabel('Document type').selectOption('lab_result');
    await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText(
      'Not enough space: 100 MB used of 500 MB, 450 MB to add.',
    );
    // The form stays editable: the user can remove the file and try again.
    await expect(dialog.getByRole('button', { name: 'Upload', exact: true })).toBeEnabled();
  });

  test('[US-042] [FR-120] a full storage warns in the dialog before anything is picked', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    docs.usage = { usedBytes: 500 * MB, quotaBytes: 500 * MB };
    await page.goto('/app/documents');
    const dialog = await openDialog(page);
    await expect(
      dialog.getByText('Your storage is full. Delete documents to add more.'),
    ).toBeVisible();
  });

  test('[US-042] [FR-119] a failed S3 post offers "Retry upload" for that file only', async ({
    page,
    backend,
  }) => {
    const { docs, gate } = await setup(page, backend);
    const harness = acceptUploads(docs);
    gate.postStatus = 500;
    await page.goto('/app/documents');
    const dialog = await openDialog(page);
    await files(dialog).setInputFiles([pdf('a.pdf')]);
    await dialog.getByLabel('Document type').selectOption('other');
    await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(dialog.getByText('“a.pdf” could not be uploaded. Try again.')).toBeVisible();
    gate.postStatus = 204;
    await dialog.getByRole('button', { name: /Retry upload/ }).click();
    await expect(dialog.locator('.ui-progress-list__item')).toContainText('Checking the file');
    expect(gate.posts.map((p) => p.status)).toEqual([500, 204]);
    expect(harness.created).toHaveLength(1);
  });

  test('[US-042] [FR-119] after 3 minutes still checking: "Still checking" tells the document will appear when ready', async ({
    page,
    backend,
  }) => {
    const { docs } = await setup(page, backend);
    acceptUploads(docs);
    await page.goto('/app/documents');
    const dialog = await openDialog(page);
    await files(dialog).setInputFiles([pdf('lent.pdf')]);
    await dialog.getByLabel('Document type').selectOption('other');
    await page.clock.install();
    await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(dialog.locator('.ui-progress-list__item')).toContainText('Checking the file');
    await expect(dialog.getByText('Still checking')).toHaveCount(0);
    await page.clock.fastForward(181_000);
    await expect(
      dialog.getByText('Still checking: the document will appear in your vault when ready.'),
    ).toBeVisible();
  });
});

test.describe('[US-043] [FR-115] pet profile section and navigation', () => {
  test('[US-043] [FR-115] the pet profile lists the 5 latest documents and "See all documents" opens the vault on that pet', async ({
    page,
    backend,
  }) => {
    const { session, docs } = await setup(page, backend);
    const [rex] = addPets(session, 1);
    const petId = rex?.petId ?? '';
    for (let n = 1; n <= 7; n += 1) {
      docs.documents.set(did(n), docItem(n, { title: `Pièce ${String(n)}`, petIds: [petId] }));
    }
    docs.listResponder = (url) => {
      if (url.searchParams.get('ids')) return undefined;
      const limit = Number(url.searchParams.get('limit') ?? 50);
      return { items: [...docs.documents.values()].slice(0, limit) };
    };
    await page.goto(`/app/pets/${petId}`);
    const section = page.locator('#pet-documents').locator('xpath=ancestor::section[1]');
    await expect(section.getByRole('heading', { level: 2, name: 'Documents' })).toBeVisible();
    await expect(section.locator('li')).toHaveCount(5);
    expect(
      docs.calls.some((c) => c.path.includes(`petId=${petId}`) && c.path.includes('limit=5')),
    ).toBe(true);
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await section.getByRole('link', { name: 'See all documents' }).click();
    await expect(page).toHaveURL(new RegExp(`/app/documents\\?pet=${petId}`));
    await expect(page.getByRole('heading', { level: 1, name: 'Rex’s documents' })).toBeVisible();
    await expect(page.locator('li.documents-card')).toHaveCount(7);
  });

  test('[US-043] [FR-115] a pet with no document says so and offers to add one', async ({
    page,
    backend,
  }) => {
    const { session } = await setup(page, backend);
    const [rex] = addPets(session, 1);
    await page.goto(`/app/pets/${rex?.petId}`);
    await expect(page.getByRole('heading', { name: 'No documents for Rex' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Add documents' })).toHaveAttribute(
      'href',
      `/app/documents?pet=${rex?.petId}`,
    );
  });

  for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
    test(`[NFR-022] the shell has "Documents" and "Vets" links that open the new screens (${lang})`, async ({
      page,
      backend,
    }) => {
      await setup(page, backend, lang);
      await page.goto('/app');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const nav = page.getByRole('navigation', { name: tr(lang, 'common', 'nav.label') });
      const toggle = page.getByRole('button', { name: tr(lang, 'common', 'nav.menuOpen') });
      if (await toggle.isVisible()) await toggle.click();
      await nav.getByRole('link', { name: tr(lang, 'common', 'nav.documents') }).click();
      await expect(page).toHaveURL(/\/app\/documents$/);
      await expect(
        page.getByRole('heading', { level: 1, name: tr(lang, 'documents', 'title') }),
      ).toBeVisible();
      if (await toggle.isVisible()) await toggle.click();
      await nav.getByRole('link', { name: tr(lang, 'common', 'nav.vets') }).click();
      await expect(page).toHaveURL(/\/app\/contacts$/);
      await expect(
        page.getByRole('heading', { level: 1, name: tr(lang, 'contacts', 'title') }),
      ).toBeVisible();
    });
  }
});
