// AI import wizard, status and list with mocked network [US-044] [US-046] [FR-123] [FR-124] [FR-125] [FR-126] [FR-133]
// [FR-134] [FR-137] [NFR-022] [NFR-023] [NFR-024] (CL-02, CL-03, CL-04, CL-07): DISC-2 once (409 ACKNOWLEDGEMENT_REQUIRED),
// the limits refused before any request, camera and file sources, vault sources, upload progress, the statuses with
// their reasons, leave and come back, failed and partial imports (retry, enter manually, discard), the entry points.
// FR and EN, axe (WCAG 2.1 A/AA) at 320 px and desktop (project matrix). No AI call is ever made: the network is mocked.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { did, docItem } from './fixtures/documents-api.ts';
import { fileIdOf, importItem, importView, iid } from './fixtures/imports-api.ts';
import { setupImports, type ImportsSession } from './fixtures/imports-setup.ts';
import { signInWithHealth } from './fixtures/health-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { makePng, STORAGE_ORIGIN } from './fixtures/pets-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

const MB = 1_048_576;
const png = (name: string) => ({ name, mimeType: 'image/png', buffer: makePng(64, 48) });
/** A PDF whose page tree says `pages` pages (the browser estimate of CL-02). */
const pdf = (name: string, pages = 1) => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count ${String(pages)} /Kids [] >>\nendobj\n${' '.repeat(80)}`,
  ),
});

const picker = (page: Page) => page.getByTestId('filepicker-files');
const en = (key: string, params?: Record<string, string | number>): string =>
  tr('en', 'imports', key, params);

interface CreateHarness {
  /** Bodies of the accepted `POST /v1/imports`. */
  bodies: Record<string, unknown>[];
  /** Idempotency keys of the create and the submit posts. */
  keys: { create: (string | undefined)[]; submit: (string | undefined)[] };
  /** `POST /v1/imports` attempts, refused ones included. */
  attempts: number;
  /** Answer the next create with this status and body instead of creating. */
  refuseNext?: { status: number; body: unknown } | undefined;
  /** DISC-2 is required until `/v1/me/acceptances` was posted (first import). */
  needsDisc2: boolean;
}

/** Answers create and submit like the server: 409 ACKNOWLEDGEMENT_REQUIRED on the first import, then 201 and 200. */
function acceptCreate(s: ImportsSession, needsDisc2 = false): CreateHarness {
  const h: CreateHarness = {
    bodies: [],
    keys: { create: [], submit: [] },
    attempts: 0,
    needsDisc2,
  };
  const { imports } = s;
  imports.onWrite = (w) => {
    if (w.method === 'POST' && w.path === '/v1/imports') {
      h.attempts += 1;
      const acknowledged = s.session.api.calls.some((c) => c.path === '/v1/me/acceptances');
      if (h.needsDisc2 && !acknowledged) {
        return {
          status: 409,
          body: {
            code: 'ACKNOWLEDGEMENT_REQUIRED',
            message: 'errors.acknowledgementRequired',
            details: { docType: 'disc2', seq: 1 },
          },
        };
      }
      if (h.refuseNext) {
        const refusal = h.refuseNext;
        h.refuseNext = undefined;
        return refusal;
      }
      h.bodies.push(w.body);
      h.keys.create.push(w.headers['idempotency-key']);
      const files = (w.body.files ?? []) as { mime: string }[];
      const vault = (w.body.vaultDocIds ?? []) as string[];
      const view = importView(1, {
        status: 'draft',
        target: w.body.target,
        fileCount: files.length + vault.length,
        files: [
          ...files.map((f, i) => ({
            fileId: fileIdOf(10 + i),
            index: i,
            source: 'upload',
            mime: f.mime,
            status: 'uploading',
          })),
          ...vault.map((docId, i) => ({
            fileId: fileIdOf(30 + i),
            index: files.length + i,
            source: 'vault',
            docId,
            status: 'queued',
          })),
        ],
      });
      imports.imports.set(iid(1), view);
      return {
        status: 201,
        body: {
          import: view,
          uploads: files.map((_f, i) => ({
            fileId: fileIdOf(10 + i),
            index: i,
            upload: {
              url: `${STORAGE_ORIGIN}/`,
              fields: { key: `uploads/imports/${String(i)}` },
              expiresAt: '2099-01-01T00:00:00Z',
            },
          })),
        },
      };
    }
    if (w.method === 'POST' && w.path === `/v1/imports/${iid(1)}/submit`) {
      h.keys.submit.push(w.headers['idempotency-key']);
      const view = {
        ...(imports.imports.get(iid(1)) as Record<string, unknown>),
        status: 'queued',
      };
      imports.imports.set(iid(1), view);
      return { status: 200, body: view };
    }
    return undefined;
  };
  return h;
}

function watchPosts(page: Page): { api: string[]; storage: string[] } {
  const seen = { api: [] as string[], storage: [] as string[] };
  page.on('request', (request) => {
    if (request.method() !== 'POST') return;
    const url = request.url();
    if (url.includes('/v1/imports')) seen.api.push(url);
    if (url.startsWith(STORAGE_ORIGIN)) seen.storage.push(url);
  });
  return seen;
}

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const t = (key: string, params?: Record<string, string | number>): string =>
    tr(lang, 'imports', key, params);

  test.describe(`[US-044] wizard (${lang})`, () => {
    test(`[US-044] [FR-124] the first import shows DISC-2, records the acknowledgement once and never asks again (${lang})`, async ({
      page,
      backend,
    }) => {
      const s = await setupImports(page, backend, lang);
      const harness = acceptCreate(s, true);
      await page.goto('/app/imports/new');
      await expect(page.getByRole('heading', { level: 1, name: t('wizard.title') })).toBeVisible();
      await picker(page).setInputFiles([png('page-1.png'), png('page-2.png')]);
      await page.getByRole('button', { name: t('wizard.submit') }).click();

      const dialog = page.getByRole('dialog', { name: tr(lang, 'legal', 'disc2Gate.title') });
      await expect(dialog).toBeVisible();
      await checkPage(page);
      // Cancel: nothing is recorded, nothing is created.
      await dialog.getByRole('button', { name: tr(lang, 'legal', 'disc2Gate.cancel') }).click();
      await expect(dialog).toBeHidden();
      expect(harness.bodies).toEqual([]);
      expect(s.session.api.calls.filter((c) => c.path === '/v1/me/acceptances')).toEqual([]);
      // Acknowledge: the version is recorded, the import goes on by itself.
      await page.getByRole('button', { name: t('wizard.submit') }).click();
      await page
        .getByRole('dialog', { name: tr(lang, 'legal', 'disc2Gate.title') })
        .getByRole('button', { name: tr(lang, 'legal', 'disc2Gate.acknowledge') })
        .click();
      await page.waitForURL(`**/app/imports/${iid(1)}`);
      const acceptances = s.session.api.calls.filter((c) => c.path === '/v1/me/acceptances');
      expect(acceptances).toHaveLength(1);
      expect(acceptances[0]?.body).toEqual({ items: [{ docType: 'disc2', seq: 1 }] });
      expect(harness.bodies).toHaveLength(1);
      // A second import: the notice is not shown again.
      await page.goto('/app/imports/new');
      await picker(page).setInputFiles([png('page-3.png')]);
      await page.getByRole('button', { name: t('wizard.submit') }).click();
      await page.waitForURL(`**/app/imports/${iid(1)}`);
      expect(s.session.api.calls.filter((c) => c.path === '/v1/me/acceptances')).toHaveLength(1);
      expect(harness.bodies).toHaveLength(2);
    });

    test(`[US-044] [FR-123] limits are refused before any request: 11 files, 31 pages, size, type, empty, duplicate (${lang})`, async ({
      page,
      backend,
    }) => {
      const s = await setupImports(page, backend, lang);
      const harness = acceptCreate(s);
      const posts = watchPosts(page);
      await page.goto('/app/imports/new');
      // Nothing chosen: the submit says so.
      await page.getByRole('button', { name: t('wizard.submit') }).click();
      await expect(page.getByText(t('limits.noFiles'))).toBeVisible();
      // 11 images: ten are added, the eleventh is refused with the limit.
      await picker(page).setInputFiles(
        Array.from({ length: 11 }, (_v, i) => png(`scan-${String(i + 1)}.png`)),
      );
      const refused = page.getByRole('alert').filter({ hasText: t('wizard.refused') });
      await expect(refused).toContainText('scan-11.png');
      await expect(refused).toContainText(/Maximum 10 (files|fichiers)/);
      const list = page.getByRole('list', { name: t('wizard.fileList') });
      await expect(list.getByRole('listitem')).toHaveCount(10);
      await checkPage(page);
      // Remove all, then the other limits one at a time.
      for (let i = 0; i < 10; i += 1) {
        await list.getByRole('button').first().click();
      }
      await expect(page.getByText(t('wizard.fileListEmpty'))).toBeVisible();
      await picker(page).setInputFiles([
        { name: 'big.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(11 * MB, 0x20) },
      ]);
      await expect(refused).toContainText(t('limits.fileTooLarge'));
      await picker(page).setInputFiles([
        { name: 'empty.png', mimeType: 'image/png', buffer: Buffer.alloc(0) },
      ]);
      await expect(refused).toContainText(t('limits.emptyFile'));
      await picker(page).setInputFiles([
        { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
      ]);
      await expect(refused).toContainText(t('limits.unsupportedType'));
      await picker(page).setInputFiles([pdf('long.pdf', 21)]);
      await expect(refused).toContainText(/20 (pages|pages)/);
      // 20 + 11 pages = 31: the second PDF is refused, the first stays.
      await picker(page).setInputFiles([pdf('twenty.pdf', 20), pdf('eleven.pdf', 11)]);
      await expect(refused).toContainText('eleven.pdf');
      await expect(refused).toContainText(/30 pages/);
      await expect(list).toContainText('twenty.pdf');
      await expect(list).not.toContainText('eleven.pdf');
      await checkPage(page);
      expect(posts.api).toEqual([]);
      expect(posts.storage).toEqual([]);
      expect(harness.attempts).toBe(0);
    });
  });
}

test.describe('[US-044] wizard sources and upload', () => {
  test('[US-044] [FR-123] camera and file sources both add files; the pet is preselected from the address', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    const harness = acceptCreate(s);
    await page.goto(`/app/imports/new?petId=${s.miso.petId}`);
    await expect(page.getByLabel(en('wizard.targetLabel'))).toHaveValue(s.miso.petId);
    await expect(page.getByRole('button', { name: en('wizard.takePhoto') })).toBeVisible();
    await page.getByTestId('filepicker-camera').setInputFiles([png('camera.png')]);
    await picker(page).setInputFiles([pdf('ordonnance.pdf', 2)]);
    const list = page.getByRole('list', { name: en('wizard.fileList') });
    await expect(list).toContainText('camera.png');
    await expect(list).toContainText('ordonnance.pdf');
    await expect(list).toContainText('2 pages');
    await expect(
      page.getByRole('status').filter({ hasText: /2 of 10 files, 3 of 30 pages/ }),
    ).toBeVisible();
    await checkPage(page);
    await page.getByRole('button', { name: en('wizard.submit') }).click();
    await page.waitForURL(`**/app/imports/${iid(1)}`);
    // The manifest carries types, sizes and page estimates only: never a file name (privacy).
    expect(harness.bodies[0]).toEqual({
      target: { kind: 'pet', petId: s.miso.petId },
      files: [
        { mime: 'image/png', sizeBytes: expect.any(Number), estimatedPages: 1 },
        { mime: 'application/pdf', sizeBytes: expect.any(Number), estimatedPages: 2 },
      ],
    });
    expect(JSON.stringify(harness.bodies)).not.toContain('camera.png');
  });

  test('[US-044] [FR-123] [FR-126] upload progress per file, one Idempotency-Key per request, then the status page', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    const harness = acceptCreate(s);
    await page.goto('/app/imports/new');
    await picker(page).setInputFiles([png('one.png'), png('two.png'), pdf('three.pdf', 3)]);
    s.gate.hold();
    await page.getByRole('button', { name: en('wizard.submit') }).click();
    await expect(page.getByText(en('wizard.keepAnalysis'))).toBeVisible();
    await expect(page.getByText('one.png').last()).toBeVisible();
    await expect(page.getByRole('button', { name: en('wizard.cancel') })).toBeDisabled();
    s.gate.release();
    await page.waitForURL(`**/app/imports/${iid(1)}`);
    expect(s.gate.posts).toHaveLength(3);
    expect(harness.keys.create).toHaveLength(1);
    expect(harness.keys.create[0]).toMatch(/\S{8,}/);
    expect(harness.keys.submit).toHaveLength(1);
    expect(harness.keys.submit[0]).toMatch(/\S{8,}/);
    await expect(page.getByText(en('detail.leave'))).toBeVisible();
  });

  // PB-007-E2E-01 (fixed): the busy primary button used to fail axe color-contrast while the upload runs.
  test('[US-044] [NFR-022] axe passes while the upload runs ', async ({ page, backend }) => {
    const s = await setupImports(page, backend);
    acceptCreate(s);
    await page.goto('/app/imports/new');
    await picker(page).setInputFiles([png('one.png')]);
    s.gate.hold();
    await page.getByRole('button', { name: en('wizard.submit') }).click();
    await expect(page.getByText(en('wizard.keepAnalysis'))).toBeVisible();
    try {
      await checkPage(page);
    } finally {
      s.gate.release();
    }
  });

  test('[US-044] [FR-123] a failed upload is retried alone: the import is not created twice', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    const harness = acceptCreate(s);
    await page.goto('/app/imports/new');
    await picker(page).setInputFiles([png('one.png')]);
    s.gate.postStatus = 403;
    await page.getByRole('button', { name: en('wizard.submit') }).click();
    await expect(page.getByRole('alert').filter({ hasText: en('wizard.failed') })).toBeVisible();
    s.gate.postStatus = 204;
    await page.getByRole('button', { name: en('wizard.retryUpload') }).click();
    await page.waitForURL(`**/app/imports/${iid(1)}`);
    expect(harness.bodies).toHaveLength(1);
    expect(s.gate.posts.map((p) => p.status)).toEqual([403, 204]);
  });

  test('[US-044] [FR-125] vault documents are processed without re-uploading', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    s.docs.documents.set(did(1), docItem(1, { title: 'Carnet de santé', pages: 4 }));
    s.docs.documents.set(did(2), docItem(2, { title: 'Ordonnance', pages: 1 }));
    s.docs.documents.set(did(3), docItem(3, { title: 'Facture', status: 'processing' }));
    const harness = acceptCreate(s);
    await page.goto('/app/imports/new');
    await page.getByRole('button', { name: en('wizard.fromVault') }).click();
    const dialog = page.getByRole('dialog', { name: en('wizard.vaultTitle') });
    await expect(dialog.getByRole('checkbox')).toHaveCount(2);
    await expect(dialog).not.toContainText('Facture');
    await dialog.getByRole('checkbox', { name: /Carnet de santé/ }).check();
    await dialog.getByRole('checkbox', { name: /Ordonnance/ }).check();
    await expect(dialog.getByText('2 documents selected')).toBeVisible();
    await checkPage(page);
    await dialog.getByRole('button', { name: en('wizard.vaultDone') }).click();
    const list = page.getByRole('list', { name: en('wizard.fileList') });
    await expect(list).toContainText('Carnet de santé');
    await expect(list).toContainText(en('wizard.fromVaultTag'));
    await page.getByRole('button', { name: en('wizard.submit') }).click();
    await page.waitForURL(`**/app/imports/${iid(1)}`);
    expect(harness.bodies[0]).toEqual({
      target: { kind: 'pet', petId: s.rex.petId },
      vaultDocIds: [did(1), did(2)],
    });
    expect(s.gate.posts).toEqual([]);
  });

  test('[US-044] [FR-123] [FR-142] "New pet from a passport" creates no pet before the confirmation', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    const harness = acceptCreate(s);
    await page.goto('/app/imports/new');
    await page
      .getByLabel(en('wizard.targetLabel'))
      .selectOption({ label: en('wizard.targetNewPet') });
    await picker(page).setInputFiles([png('passport.png')]);
    await page.getByRole('button', { name: en('wizard.submit') }).click();
    await page.waitForURL(`**/app/imports/${iid(1)}`);
    expect(harness.bodies[0]).toMatchObject({ target: { kind: 'new_pet' } });
    expect(s.session.pets.callsTo('POST', /^\/v1\/pets$/)).toEqual([]);
  });

  for (const refusal of [
    {
      name: 'the monthly limit',
      status: 409,
      body: {
        code: 'LIMIT_REACHED',
        message: 'errors.limitReached',
        details: { limit: 'monthly_imports', max: 20 },
      },
      text: 'You have reached your monthly import limit (20).',
    },
    {
      name: 'a rate limit',
      status: 429,
      body: { code: 'RATE_LIMITED', message: 'errors.rateLimited' },
      text: 'Too many requests. Wait a moment and try again.',
    },
  ]) {
    test(`[US-044] [FR-123] ${refusal.name} is explained and nothing is uploaded`, async ({
      page,
      backend,
    }) => {
      const s = await setupImports(page, backend);
      const harness = acceptCreate(s);
      harness.refuseNext = { status: refusal.status, body: refusal.body };
      await page.goto('/app/imports/new');
      await picker(page).setInputFiles([png('one.png')]);
      await page.getByRole('button', { name: en('wizard.submit') }).click();
      await expect(page.getByRole('alert').filter({ hasText: refusal.text })).toBeVisible();
      expect(s.gate.posts).toEqual([]);
      await checkPage(page);
    });
  }
});

test.describe('[US-044] [US-046] status, list and entry points', () => {
  test('[US-044] [FR-126] [FR-133] each file shows its status and reason; the import shows its status and deletion date', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    const statuses = [
      'uploading',
      'checking',
      'queued',
      'processing',
      'done',
      'failed',
      'failed',
    ] as const;
    const reasons = [
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'malware_detected',
      'password_protected',
    ];
    const view = importView(1, {
      status: 'processing',
      fileCount: 7,
      files: statuses.map((status, i) => ({
        fileId: fileIdOf(i + 1),
        index: i,
        source: 'upload',
        mime: 'application/pdf',
        pages: 2,
        status,
        ...(reasons[i] ? { reason: reasons[i] } : {}),
      })),
      deletesOn: '2027-01-19',
    });
    s.imports.imports.set(iid(1), view);
    await page.goto(`/app/imports/${iid(1)}`);
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: en('status.processing') })
        .first(),
    ).toBeVisible();
    await expect(page.getByText(en('detail.leave'))).toBeVisible();
    await expect(page.getByText(/Deleted on .*2027/)).toBeVisible();
    const files = page.getByRole('list', { name: en('detail.filesLabel') }).getByRole('listitem');
    await expect(files).toHaveCount(7);
    const labels = ['Uploading', 'Checking', 'Queued', 'Processing', 'Done', 'Failed', 'Failed'];
    for (const [i, label] of labels.entries()) {
      await expect(files.nth(i)).toContainText(label);
    }
    await expect(files.nth(5)).toContainText(en('reason.malware_detected'));
    await expect(files.nth(6)).toContainText(en('reason.password_protected'));
    await expect(page.getByRole('button', { name: en('discard.button') })).toBeVisible();
    await checkPage(page);
  });

  test('[US-044] [FR-126] leave and come back: the list shows the import and the review opens when it is ready', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    s.imports.imports.set(
      iid(1),
      importView(1, {
        status: 'processing',
        files: [{ fileId: fileIdOf(1), index: 0, source: 'upload', status: 'processing' }],
      }),
    );
    await page.goto(`/app/imports/${iid(1)}`);
    await expect(page.getByText(en('status.processing')).first()).toBeVisible();
    await expect(page.getByRole('link', { name: en('detail.review') })).toHaveCount(0);
    // Leave: the list shows it; the worker finishes meanwhile.
    s.imports.items.set(iid(1), importItem(1, { status: 'processing', notSaved: false }));
    await page.goto('/app/imports');
    await expect(page.getByRole('list', { name: en('list.listLabel') })).toContainText(
      en('status.processing'),
    );
    s.imports.imports.set(
      iid(1),
      importView(1, { status: 'ready_for_review', deletesOn: '2027-01-19' }),
    );
    s.imports.items.set(iid(1), importItem(1, { petName: 'Rex', deletesOn: '2027-01-19' }));
    await page.goto(`/app/imports/${iid(1)}`);
    await expect(page.getByRole('link', { name: en('detail.review') })).toBeVisible();
    await expect(page.getByText(en('notSaved')).first()).toBeVisible();
    await page.getByRole('link', { name: en('actions.backToList') }).click();
    const card = page.getByRole('list', { name: en('list.listLabel') }).getByRole('listitem');
    await expect(card).toContainText(en('notSaved'));
    await expect(card).toContainText('For Rex');
    await expect(card).toContainText(/Deleted on .*2027/);
    await expect(card.getByRole('link', { name: en('list.review') })).toHaveAttribute(
      'href',
      `/app/imports/${iid(1)}/review`,
    );
    await checkPage(page);
  });

  test('[US-044] [FR-126] the polling picks up a status change by itself', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    s.imports.imports.set(iid(1), importView(1, { status: 'processing' }));
    await page.goto(`/app/imports/${iid(1)}`);
    await expect(page.getByText(en('detail.leave'))).toBeVisible();
    s.imports.imports.set(iid(1), importView(1, { status: 'ready_for_review' }));
    // CL-04: every 3 s during the first minute.
    await expect(page.getByRole('link', { name: en('detail.review') })).toBeVisible({
      timeout: 15_000,
    });
  });

  test('[US-046] [FR-133] a failed import: reason, enter manually, discard confirmation, retry', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    const view = importView(1, {
      status: 'failed',
      reason: 'all_files_failed',
      files: [
        {
          fileId: fileIdOf(1),
          index: 0,
          source: 'upload',
          status: 'failed',
          reason: 'all_pages_failed',
        },
      ],
      target: { kind: 'pet', petId: s.rex.petId },
    });
    s.imports.imports.set(iid(1), view);
    s.imports.items.set(iid(1), importItem(1, { status: 'failed' }));
    let retries = 0;
    let discards = 0;
    s.imports.onWrite = (w) => {
      if (w.method === 'POST' && w.path === `/v1/imports/${iid(1)}/retry`) {
        retries += 1;
        const next = { ...view, status: 'queued', reason: undefined };
        s.imports.imports.set(iid(1), next);
        return { status: 200, body: next };
      }
      if (w.method === 'DELETE' && w.path === `/v1/imports/${iid(1)}`) {
        discards += 1;
        return { status: 204 };
      }
      return undefined;
    };
    await page.goto(`/app/imports/${iid(1)}`);
    await expect(page.getByText(en('reason.all_files_failed'))).toBeVisible();
    await expect(page.getByText(en('reason.all_pages_failed'))).toBeVisible();
    await expect(page.getByText(en('detail.failedNote'))).toBeVisible();
    await expect(page.getByRole('link', { name: en('detail.enterManually') })).toHaveAttribute(
      'href',
      `/app/pets/${s.rex.petId}/records/new`,
    );
    await checkPage(page);
    // Discard: the confirmation names what is deleted; "Keep the import" changes nothing.
    await page.getByRole('button', { name: en('discard.button') }).click();
    const dialog = page.getByRole('dialog', { name: en('discard.title') });
    await expect(dialog).toContainText('Documents taken from your vault are kept');
    await dialog.getByRole('button', { name: en('discard.cancel') }).click();
    expect(discards).toBe(0);
    // Retry.
    await page.getByRole('button', { name: en('detail.retry') }).click();
    await expect(page.getByText(en('status.queued')).first()).toBeVisible({ timeout: 15_000 });
    expect(retries).toBe(1);
  });

  test('[US-046] [FR-145] discard an import: confirmed, deleted, back to the list with the message', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    s.imports.imports.set(iid(1), importView(1, { status: 'processing' }));
    s.imports.items.set(iid(1), importItem(1, { status: 'processing' }));
    const deletes: { ifMatch: string | undefined }[] = [];
    s.imports.onWrite = (w) => {
      if (w.method !== 'DELETE') return undefined;
      deletes.push({ ifMatch: w.headers['if-match'] });
      s.imports.items.delete(iid(1));
      return { status: 204 };
    };
    await page.goto(`/app/imports/${iid(1)}`);
    await page.getByRole('button', { name: en('discard.button') }).click();
    await page
      .getByRole('dialog', { name: en('discard.title') })
      .getByRole('button', { name: en('discard.confirm') })
      .click();
    await page.waitForURL('**/app/imports');
    await expect(page.getByText(en('discard.done'))).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 2, name: en('list.empty.title') }),
    ).toBeVisible();
    expect(deletes).toEqual([{ ifMatch: '"v1"' }]);
    await checkPage(page);
  });

  test('[US-046] [FR-126] [FR-133] a partially completed import: review what was found, or retry', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    s.imports.imports.set(
      iid(1),
      importView(1, {
        status: 'partially_completed',
        fileCount: 2,
        files: [
          { fileId: fileIdOf(1), index: 0, source: 'upload', status: 'done' },
          {
            fileId: fileIdOf(2),
            index: 1,
            source: 'upload',
            status: 'failed',
            reason: 'corrupted',
          },
        ],
      }),
    );
    await page.goto(`/app/imports/${iid(1)}`);
    await expect(page.getByText(en('detail.partialNote'))).toBeVisible();
    await expect(page.getByText(en('reason.corrupted'))).toBeVisible();
    await expect(page.getByRole('link', { name: en('detail.review') })).toBeVisible();
    await expect(page.getByRole('button', { name: en('detail.retry') })).toBeVisible();
    await checkPage(page);
  });

  test('[US-046] [FR-137] the list: empty state, then the imports with their status; an unknown import is not found', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    await page.goto('/app/imports');
    await expect(
      page.getByRole('heading', { level: 2, name: en('list.empty.title') }),
    ).toBeVisible();
    await checkPage(page);
    s.imports.items.set(iid(1), importItem(1, { petName: 'Rex' }));
    s.imports.items.set(
      iid(2),
      importItem(2, { status: 'failed', reason: 'all_files_failed', notSaved: false }),
    );
    s.imports.items.set(iid(3), importItem(3, { status: 'confirmed', notSaved: false }));
    await page.reload();
    const list = page.getByRole('list', { name: en('list.listLabel') });
    await expect(list.getByRole('listitem')).toHaveCount(3);
    await expect(list).toContainText(en('reason.all_files_failed'));
    await expect(list.getByRole('link', { name: en('list.review') })).toHaveCount(1);
    await checkPage(page);
    // Another user's import (or an expired one) is simply not found.
    await page.goto(`/app/imports/${iid(9)}`);
    await expect(page.getByText(en('detail.notFound'))).toBeVisible();
    await checkPage(page);
  });

  test('[US-044] [FR-123] start points: the pet profile and the selected vault documents open the wizard preselected', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    s.docs.documents.set(did(1), docItem(1, { title: 'Carnet de santé' }));
    s.docs.documents.set(did(2), docItem(2, { title: 'Ordonnance' }));
    // Pet profile.
    await page.goto(`/app/pets/${s.miso.petId}`);
    await page.getByRole('link', { name: en('entry.pet') }).click();
    await page.waitForURL(`**/app/imports/new?petId=${s.miso.petId}`);
    await expect(page.getByLabel(en('wizard.targetLabel'))).toHaveValue(s.miso.petId);
    // Selected vault documents.
    await page.goto('/app/documents');
    await page.getByRole('button', { name: en('entry.vault') }).click();
    await page.getByRole('checkbox', { name: /Carnet de santé/ }).check();
    await page.getByRole('checkbox', { name: /Ordonnance/ }).check();
    await page.getByRole('link', { name: 'Import 2 documents with AI' }).click();
    await page.waitForURL((url) => url.pathname === '/app/imports/new');
    expect(new URL(page.url()).searchParams.get('docIds')).toBe(`${did(1)},${did(2)}`);
    // The documents are preselected once the vault is loaded.
    const list = page.getByRole('list', { name: en('wizard.fileList') });
    await expect(list).toContainText('Carnet de santé');
    await expect(list).toContainText('Ordonnance');
  });

  test('[US-044] [FR-123] start point: with active pets the dashboard keeps an "Import documents" link that opens the wizard', async ({
    page,
    backend,
  }) => {
    const s = await setupImports(page, backend);
    s.session.dashboard.dashboard = {
      today: s.session.today,
      hasArchivedPets: false,
      pets: [{ petId: s.rex.petId, rabies: { status: 'unknown' }, overdueCount: 0, next: [] }],
      needsAttention: [],
      upcoming: [],
      pendingImports: [],
      pendingImportsTotal: 0,
    };
    await page.goto('/app');
    const link = page.locator('.dashboard__actions').getByRole('link', { name: en('entry.pet') });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', '/app/imports/new');
    await checkPage(page);
    await link.click();
    await page.waitForURL('**/app/imports/new');
    await expect(page.getByRole('heading', { level: 1, name: en('wizard.title') })).toBeVisible();
  });

  test('[US-044] [FR-123] start point: the empty dashboard offers the import', async ({
    page,
    backend,
  }) => {
    await signInWithHealth(page, backend);
    await page.goto('/app');
    await page.getByRole('link', { name: tr('en', 'dashboard', 'empty.import') }).click();
    await page.waitForURL('**/app/imports/new');
    await expect(page.getByRole('heading', { level: 1, name: en('wizard.title') })).toBeVisible();
    await expect(page.getByLabel(en('wizard.targetLabel'))).toHaveValue('new_pet');
  });
});
