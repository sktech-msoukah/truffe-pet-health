// Documents of a health record with mocked network [US-043] [FR-117] [FR-176] [NFR-022] [NFR-023] [NFR-024]
// (CL-10): the "Documents" section of the record page (linked documents with their links), "Link a document" through
// the picker (this pet first, only `available` documents), "Upload and link" (linked once the check is over, with the
// hint while waiting), "Unlink" with a 10-second undo, and the refusals (limit, failure). FR and EN, axe (WCAG 2.1 A/AA)
// at 320 px and desktop (project matrix). Synthetic data only.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import {
  acceptUploads,
  did,
  docItem,
  installDocumentsApi,
  type DocumentsApi,
  type DocumentsWrite,
} from './fixtures/documents-api.ts';
import { recordBase, rid, shiftDay } from './fixtures/health-api.ts';
import { addPets, signInWithHealth, type HealthSession } from './fixtures/health-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';
import { installStorageGate } from './fixtures/storage-gate.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

interface Summary {
  docId: string;
  title: string;
  docType: string;
  docDate: string;
  status: 'available';
  pages: number;
}
const summary = (n: number, title: string): Summary => ({
  docId: did(n),
  title,
  docType: 'prescription',
  docDate: '2026-11-15',
  status: 'available',
  pages: 3,
});

async function setup(
  page: Page,
  backend: Parameters<typeof signInWithHealth>[1],
  lang: Lang = 'en',
  linked: Summary[] = [],
) {
  const session = await signInWithHealth(page, backend, lang);
  const docs = await installDocumentsApi(page);
  const gate = await installStorageGate(page);
  const [rex, miso] = addPets(session, 2);
  const petId = rex?.petId ?? '';
  const record = recordBase(petId, 4, 'vaccination', {
    date: shiftDay(session.today, -100),
    valences: ['rabies'],
    product: 'Nobivac',
    version: 4,
    documents: linked,
  });
  session.health.records.set(rid(4), record);
  linkMock(session, docs, petId);
  return { session, docs, gate, petId, misoId: miso?.petId ?? '', record };
}

/** PUT / DELETE of `/pets/:p/records/:r/documents/:d`: keeps the record's `documents` in step with the links. */
function linkMock(session: HealthSession, docs: DocumentsApi, petId: string): void {
  const before = docs.onWrite;
  docs.onWrite = (w: DocumentsWrite) => {
    const m = /^\/v1\/pets\/[^/]+\/records\/([^/]+)\/documents\/([^/]+)$/.exec(w.path);
    if (!m) return before?.(w);
    const record = session.health.records.get(m[1] ?? '') as { documents: Summary[] } | undefined;
    const docId = m[2] ?? '';
    if (!record) return { status: 404, body: { code: 'NOT_FOUND', message: 'errors.notFound' } };
    if (w.method === 'PUT') {
      const item = docs.documents.get(docId);
      if (!record.documents.some((d) => d.docId === docId)) {
        record.documents.push({
          docId,
          title: typeof item?.title === 'string' ? item.title : 'Document',
          docType: typeof item?.docType === 'string' ? item.docType : 'other',
          docDate: '2026-11-15',
          status: 'available',
          pages: 1,
        });
      }
      return {
        status: 200,
        body: { petId, recordId: m[1], docId, linkedAt: '2026-12-26T10:00:00Z' },
      };
    }
    if (w.method === 'DELETE') {
      record.documents = record.documents.filter((d) => d.docId !== docId);
      return { status: 204 };
    }
    return undefined;
  };
}

const recordUrl = (petId: string): string => `/app/pets/${petId}/records/${rid(4)}`;
const section = (page: Page) =>
  page.locator('#record-documents').locator('xpath=ancestor::section[1]');

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  test.describe(`[US-043] record documents (${lang})`, () => {
    test(`[US-043] [FR-117] the record lists its linked documents with an open link, or says there is none (${lang})`, async ({
      page,
      backend,
    }) => {
      const { petId } = await setup(page, backend, lang, [summary(1, 'Ordonnance Amoxicilline')]);
      await page.goto(recordUrl(petId));
      await expect(
        section(page).getByRole('heading', {
          level: 2,
          name: tr(lang, 'records', 'documents.title'),
        }),
      ).toBeVisible();
      await expect(
        section(page).getByRole('link', { name: 'Ordonnance Amoxicilline' }),
      ).toHaveAttribute('href', `/app/documents/${did(1)}`);
      await expect(
        section(page).getByRole('button', { name: tr(lang, 'records', 'link.link') }),
      ).toBeVisible();
      await expect(
        section(page).getByRole('button', { name: tr(lang, 'records', 'link.upload') }),
      ).toBeVisible();
      await checkPage(page);
    });

    test(`[US-043] [FR-117] no linked document: the section says so and the picker opens with the vault (${lang})`, async ({
      page,
      backend,
    }) => {
      const { petId, docs } = await setup(page, backend, lang);
      docs.documents.set(did(1), docItem(1, { title: 'Ordonnance Amoxicilline' }));
      await page.goto(recordUrl(petId));
      await expect(section(page).getByText(tr(lang, 'records', 'documents.empty'))).toBeVisible();
      await section(page)
        .getByRole('button', { name: tr(lang, 'records', 'link.link') })
        .click();
      const dialog = page.getByRole('dialog', { name: tr(lang, 'documents', 'links.linkTitle') });
      await expect(dialog.getByRole('button', { name: /Ordonnance Amoxicilline/ })).toBeVisible();
      await checkPage(page);
    });
  });
}

test.describe('[US-043] [FR-117] link, upload and link, unlink', () => {
  test('[US-043] [FR-117] "Link a document" offers the available documents (this pet first), searches by title and links with a PUT', async ({
    page,
    backend,
  }) => {
    const { petId, misoId, docs } = await setup(page, backend, 'en', [summary(4, 'Déjà lié')]);
    docs.documents.set(did(1), docItem(1, { title: 'Carnet de Miso', petIds: [misoId] }));
    docs.documents.set(did(2), docItem(2, { title: 'Ordonnance Rex', petIds: [petId] }));
    docs.documents.set(did(3), docItem(3, { title: 'En cours', status: 'processing' }));
    docs.documents.set(did(4), docItem(4, { title: 'Déjà lié', petIds: [petId] }));
    await page.goto(recordUrl(petId));
    await section(page).getByRole('button', { name: 'Link a document' }).click();
    const dialog = page.getByRole('dialog', { name: 'Link a document' });
    const choices = dialog.locator('.documents-picker__choice');
    // This pet's document first; the other pet's one says linking attaches it; checking and linked ones are absent.
    await expect(choices).toHaveCount(2);
    await expect(choices.nth(0)).toContainText('Ordonnance Rex');
    await expect(choices.nth(1)).toContainText('Carnet de Miso');
    await expect(choices.nth(1)).toContainText('The document will also be attached to Rex.');
    await expect(choices.nth(0)).not.toContainText('also be attached');
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await dialog.getByLabel('Search for a document').fill('miso');
    await expect(choices).toHaveCount(1);
    await dialog.getByLabel('Search for a document').fill('zzz');
    await expect(dialog.getByText('No document available to link.')).toBeVisible();
    await dialog.getByLabel('Search for a document').fill('');
    await choices.nth(1).click();
    await expect(dialog).toBeHidden();
    await expect(section(page).getByText('Document linked to the entry.')).toBeVisible();
    await expect(section(page).getByRole('link', { name: 'Carnet de Miso' })).toBeVisible();
    expect(docs.writes).toHaveLength(1);
    expect(docs.writes[0]?.method).toBe('PUT');
    expect(docs.writes[0]?.path).toBe(`/v1/pets/${petId}/records/${rid(4)}/documents/${did(1)}`);
  });

  test('[US-043] [FR-117] "Upload and link": the hint shows while the file is checked, then the document is linked', async ({
    page,
    backend,
  }) => {
    const { petId, docs } = await setup(page, backend);
    const harness = acceptUploads(docs);
    await page.goto(recordUrl(petId));
    await section(page).getByRole('button', { name: 'Upload and link' }).click();
    const dialog = page.getByRole('dialog', { name: 'Upload a document and link it' });
    await expect(dialog.getByRole('checkbox', { name: 'Rex' })).toBeChecked();
    await dialog.getByTestId('filepicker-files').setInputFiles([
      {
        name: 'resultat-prise-de-sang.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.concat([Buffer.from('%PDF-1.4 '), Buffer.alloc(200, 0x20)]),
      },
    ]);
    await dialog.getByLabel('Document type').selectOption('lab_result');
    await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(dialog.locator('.ui-progress-list__item')).toContainText('Checking the file');
    await expect(
      section(page).getByText('The document will be linked once the check is finished.'),
    ).toBeVisible();
    await expect(
      section(page).getByText(
        'If you leave this page before the check ends, the document stays in your vault without being linked.',
      ),
    ).toBeVisible();
    expect(docs.writes.filter((w) => w.method === 'PUT')).toHaveLength(0);
    harness.settle(harness.created[0] ?? '', 'available');
    await expect(section(page).getByText('Document linked to the entry.')).toBeVisible({
      timeout: 20_000,
    });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(section(page).getByRole('link', { name: 'resultat-prise-de-sang' })).toBeVisible();
    const put = docs.writes.filter((w) => w.method === 'PUT');
    expect(put).toHaveLength(1);
    expect(put[0]?.path).toBe(
      `/v1/pets/${petId}/records/${rid(4)}/documents/${harness.created[0]}`,
    );
    // The upload itself carried the pet of the record.
    expect((harness.manifests[0]?.files as { petIds: string[] }[])[0]?.petIds).toEqual([petId]);
  });

  test('[US-043] [FR-117] a file rejected after "Upload and link" is not linked', async ({
    page,
    backend,
  }) => {
    const { petId, docs } = await setup(page, backend);
    const harness = acceptUploads(docs);
    await page.goto(recordUrl(petId));
    await section(page).getByRole('button', { name: 'Upload and link' }).click();
    const dialog = page.getByRole('dialog', { name: 'Upload a document and link it' });
    await dialog
      .getByTestId('filepicker-files')
      .setInputFiles([
        { name: 'suspect.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 x') },
      ]);
    await dialog.getByLabel('Document type').selectOption('other');
    await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(dialog.locator('.ui-progress-list__item')).toContainText('Checking the file');
    harness.settle(harness.created[0] ?? '', 'rejected', 'infected');
    await expect(dialog.locator('.ui-progress-list__item')).toContainText('Rejected', {
      timeout: 20_000,
    });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(section(page).getByText('No linked documents.')).toBeVisible();
    expect(docs.writes.filter((w) => w.method === 'PUT')).toHaveLength(0);
  });

  test('[US-043] [FR-117] "Unlink" removes the link at once and "Undo" links the document again', async ({
    page,
    backend,
  }) => {
    const { petId, docs } = await setup(page, backend, 'en', [
      summary(1, 'Ordonnance Amoxicilline'),
    ]);
    docs.documents.set(did(1), docItem(1, { title: 'Ordonnance Amoxicilline', petIds: [petId] }));
    await page.goto(recordUrl(petId));
    await section(page).getByRole('button', { name: 'Unlink “Ordonnance Amoxicilline”' }).click();
    await expect(section(page).getByText('Document unlinked from the entry.')).toBeVisible();
    await expect(section(page).getByText('No linked documents.')).toBeVisible();
    const undo = section(page).getByRole('button', { name: 'Undo' });
    await expect(undo).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await undo.click();
    await expect(
      section(page).getByRole('link', { name: 'Ordonnance Amoxicilline' }),
    ).toBeVisible();
    await expect(section(page).getByRole('button', { name: 'Undo' })).toHaveCount(0);
    expect(docs.writes.map((w) => w.method)).toEqual(['DELETE', 'PUT']);
  });

  test('[US-043] [FR-117] the undo offer ends after 10 seconds', async ({ page, backend }) => {
    const { petId, docs } = await setup(page, backend, 'en', [
      summary(1, 'Ordonnance Amoxicilline'),
    ]);
    docs.documents.set(did(1), docItem(1, { title: 'Ordonnance Amoxicilline', petIds: [petId] }));
    await page.goto(recordUrl(petId));
    await page.clock.install();
    await section(page).getByRole('button', { name: 'Unlink “Ordonnance Amoxicilline”' }).click();
    await expect(section(page).getByRole('button', { name: 'Undo' })).toBeVisible();
    await page.clock.fastForward(9_000);
    await expect(section(page).getByRole('button', { name: 'Undo' })).toBeVisible();
    await page.clock.fastForward(2_000);
    await expect(section(page).getByRole('button', { name: 'Undo' })).toHaveCount(0);
  });

  test('[US-043] [FR-117] a failing link says so; the 20-document limit of an entry is explained', async ({
    page,
    backend,
  }) => {
    const { petId, docs } = await setup(page, backend);
    docs.documents.set(did(1), docItem(1, { title: 'Ordonnance Rex', petIds: [petId] }));
    const inner = docs.onWrite;
    let attempt = 0;
    docs.onWrite = (w) => {
      if (w.method !== 'PUT') return inner?.(w);
      attempt += 1;
      return attempt === 1
        ? { status: 500, body: { code: 'INTERNAL', message: 'errors.internal' } }
        : {
            status: 409,
            body: {
              code: 'LIMIT_REACHED',
              message: 'errors.limitReached',
              details: { limit: 'links_per_record', max: 20 },
            },
          };
    };
    await page.goto(recordUrl(petId));
    await section(page).getByRole('button', { name: 'Link a document' }).click();
    const dialog = page.getByRole('dialog', { name: 'Link a document' });
    await dialog.getByRole('button', { name: /Ordonnance Rex/ }).click();
    await expect(page.getByText('The link could not be changed. Try again.')).toBeVisible();
    await dialog.getByRole('button', { name: /Ordonnance Rex/ }).click();
    await expect(page.getByText('This entry already has 20 linked documents.')).toBeVisible();
    await expect(section(page).getByText('No linked documents.')).toBeVisible();
  });
});
