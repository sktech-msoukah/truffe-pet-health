import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  CHIP_MIMOSA,
  IMPORT_POLL_TIMEOUT_MS,
  api,
  acknowledgeDisc2,
  createImport,
  docTracker,
  endFreshUser,
  eicarBytes,
  fixedPet,
  fixture,
  functionNameOf,
  getImport,
  getReview,
  listImports,
  listNotifications,
  logEvents,
  mustReview,
  passwordProtectedPdf,
  pdfBytes,
  pollImport,
  pollUntil,
  readDisc2,
  readQuota,
  runImport,
  sleep,
  startFreshUser,
  startImport,
  startImports,
  token,
  uploadOne,
  whenFake,
  isTerminal,
  type CreateInput,
  type ImportsSuite,
  type PetsSuite,
} from './helpers.ts';

/**
 * [US-044] [FR-123] [FR-124] [FR-125] [FR-126] [NFR-012] [NFR-001] Photograph several passport pages at once, on dev with
 * the FAKE extractor (T036). Opt-in: RUN_ACCEPTANCE=1. The suite first reads the dev parameter
 * /truffe-pet-health/dev/imports/extractor-mode and skips when a Bedrock window is open. Main user and dog "Rex" (found
 * or created, never deleted). The e-mail step is ENVIRONMENT-BLOCKED (OQ-1, no SES sender): it is asserted by the
 * `ImportEmailSkipped { reason: 'no_sender' }` log event of import-worker and by the absence of any send event.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-044 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-044 acceptance (dev, fake extractor)', { timeout: 600_000 }, () => {
  let suite: ImportsSuite;
  let fresh: PetsSuite | undefined;
  let rexId = '';
  const mode = () => suite?.mode;

  beforeAll(async () => {
    suite = await startImports('r7a');
    if (suite.mode.ok) rexId = await fixedPet(suite.s, 'Rex');
  });
  afterAll(async () => {
    await suite?.imports.cleanup();
    await suite?.docs.cleanup();
    await endFreshUser(fresh);
  });

  const target = () => ({ kind: 'pet', petId: rexId }) as const;

  it(
    '[US-044] [FR-124] First import shows AI notice: refused without DISC-2 naming the version, accepted once acknowledged and recorded',
    whenFake(mode, async () => {
      fresh = await startFreshUser('r7n');
      const petRes = await api<{ pet: { petId: string } }>(fresh.rt, 'POST', '/v1/pets', {
        token: token(fresh),
        body: { name: 'Rex', species: 'dog' },
        headers: { 'idempotency-key': `acc7-${fresh.runId}-pet-0001` },
      });
      expect(petRes.status).toBe(201);
      const body: CreateInput = {
        target: { kind: 'pet', petId: petRes.body.pet.petId },
        files: [{ mime: 'image/png', sizeBytes: 1000 }],
      };
      const refused = await createImport(fresh, body);
      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(refused.body.code).toBe('ACKNOWLEDGEMENT_REQUIRED');
      expect(refused.body.details).toMatchObject({ docType: 'disc2', seq: 1 });
      expect(await readDisc2(fresh)).toBeUndefined();

      const ack = await acknowledgeDisc2(fresh, 1);
      expect(ack.status).toBe(200);
      const recorded = await readDisc2(fresh);
      expect(recorded?.seq).toBe(1);
      expect(recorded?.acceptedAt).toBeDefined();
      // "Acknowledgement recorded once": the second create passes without a new acknowledgement.
      const again = await createImport(fresh, body);
      expect(again.status, JSON.stringify(again.body)).toBe(201);
      const cleanup = await api(fresh.rt, 'DELETE', `/v1/imports/${again.body.import.importId}`, {
        token: token(fresh),
        headers: { 'if-match': `"v${again.body.import.version}"` },
      });
      expect([204, 404]).toContain(cleanup.status);
    }),
  );

  let uploaded: Awaited<ReturnType<typeof runImport>> | undefined;
  const notifiedSince = Date.now();

  it(
    '[US-044] [FR-123] [FR-126] Upload several files: 4 passport photos and 1 PDF prescription end "ready for review", processing per file',
    whenFake(mode, async () => {
      const { s } = suite;
      const quotaBefore = await readQuota(s);
      const files = [
        fixture('passport-legacy-identification.png'),
        fixture('passport-legacy-rabies.png'),
        fixture('stamped-batch.png'),
        fixture('rabies-no-valid-until.png'),
        fixture('prescription-2p.pdf'),
      ];
      const started = await startImport(suite, {
        target: target(),
        files,
        estimatedPages: [1, 1, 1, 1, 2],
      });
      expect(started.created.import.status).toBe('draft');
      expect(started.created.uploads).toHaveLength(5);
      expect(started.created.import.deletesOn).toBeDefined();
      expect(started.submitted.status).toBe('queued');
      // Status per file while it runs: every file shows one of the six states of CL-04.
      const states = new Set(['uploading', 'checking', 'queued', 'processing', 'done', 'failed']);
      expect(started.submitted.files.every((f) => states.has(f.status))).toBe(true);
      // The user can leave: nothing is needed from the client, the import ends by itself.
      const view = await pollImport(
        s,
        started.importId,
        isTerminal,
        'five files reach a terminal status',
      );
      expect(view.status, JSON.stringify(view)).toBe('ready_for_review');
      expect(view.files.map((f) => f.status)).toEqual(['done', 'done', 'done', 'done', 'done']);
      expect(view.processor).toBe('fake');
      expect(view.pageCount).toBe(6);
      expect(view.deletesOn).toBeDefined();
      uploaded = { ...started, view, ms: Date.now() - started.submittedAtMs };
      const after = await readQuota(s);
      expect(after.importsCounted).toBe(quotaBefore.importsCounted + 1);
      expect(after.importsCommitted).toBe(quotaBefore.importsCommitted + 1);
      expect(after.pages).toBe(quotaBefore.pages + 6);
    }),
  );

  it(
    '[US-044] [FR-126] In-app notification "import_ready" is created, and the e-mail step is ENVIRONMENT-BLOCKED (no SES call)',
    whenFake(mode, async () => {
      if (uploaded === undefined) throw new Error('The five-file import did not run.');
      const { s } = suite;
      const list = await pollUntil(
        'notification import_ready',
        async () => {
          const res = await listNotifications(s, 50);
          return res.body.items.find(
            (n) => n.type === 'import_ready' && n.params.importId === uploaded?.importId,
          );
        },
        60_000,
        3_000,
      );
      expect(list.params.fileCount).toBe(5);
      expect(list.link ?? '').toContain(uploaded.importId);
      // ENV-BLOCKED: no SES sender exists, the worker logs the skip and never a send.
      const fn = functionNameOf(s.rt, 'import-worker');
      const skipped = await pollUntil(
        'ImportEmailSkipped log',
        async () => {
          const events = await logEvents(
            s.rt,
            fn,
            ['ImportEmailSkipped', uploaded?.importId ?? ''],
            notifiedSince - 60_000,
          );
          return events.length > 0 ? events : undefined;
        },
        90_000,
        5_000,
      );
      expect(skipped.join('\n')).toContain('no_sender');
      for (const marker of ['ImportEmailSent', 'SendEmail', 'ses:Send']) {
        const sent = await logEvents(s.rt, fn, [marker, uploaded.importId], notifiedSince - 60_000);
        expect(sent, marker).toEqual([]);
      }
      recordNote('SC-007-002 five files', uploaded.ms);
    }),
  );

  it(
    '[US-044] [FR-123] Limits: 11 files and 31 pages cannot be submitted (400 with the limit), and a 31-page batch ends "failed: too_many_pages" without using the quota',
    whenFake(mode, async () => {
      const { s } = suite;
      const eleven = await createImport(s, {
        target: target(),
        files: Array.from({ length: 11 }, () => ({ mime: 'image/png', sizeBytes: 1000 })),
      });
      expect(eleven.status).toBe(400);
      expect(eleven.body.details?.issues?.some((i) => i.code === 'too_many_files')).toBe(true);
      const pages = await createImport(s, {
        target: target(),
        files: [
          { mime: 'application/pdf', sizeBytes: 1000, estimatedPages: 16 },
          { mime: 'application/pdf', sizeBytes: 1000, estimatedPages: 15 },
          { mime: 'application/pdf', sizeBytes: 1000, estimatedPages: 1 },
        ],
      });
      expect(pages.status).toBe(400);
      expect(pages.body.details?.issues?.some((i) => i.code === 'too_many_pages')).toBe(true);

      // The server is authoritative after preparation: three PDFs of 11, 10 and 10 pages, no estimate sent.
      const before = await readQuota(s);
      const files = [
        { name: 'p11.pdf', mime: 'application/pdf', bytes: await pdfBytes(11, 'limit-a') },
        { name: 'p10a.pdf', mime: 'application/pdf', bytes: await pdfBytes(10, 'limit-b') },
        { name: 'p10b.pdf', mime: 'application/pdf', bytes: await pdfBytes(10, 'limit-c') },
      ];
      const done = await runImport(suite, { target: target(), files }, '31-page batch');
      expect(done.view.status).toBe('failed');
      expect(done.view.reason).toBe('too_many_pages');
      expect(done.view.actions ?? []).not.toContain('review');
      const after = await readQuota(s);
      expect(after.importsCounted).toBe(before.importsCounted);
      expect(after.importsCommitted).toBe(before.importsCommitted);
    }),
  );

  it(
    '[US-044] [FR-125] From the vault: 2 documents already in the vault are processed without re-uploading, and the vault keeps them',
    whenFake(mode, async () => {
      const { s } = suite;
      const tr = docTracker(s);
      const a = fixture('passport-legacy-identification.png');
      const b = fixture('passport-legacy-rabies.png');
      const docA = await uploadOne(
        s,
        {
          bytes: a.bytes,
          mime: a.mime,
          title: 'US-044 vault A',
          docType: 'other',
          petIds: [rexId],
        },
        tr,
      );
      const docB = await uploadOne(
        s,
        {
          bytes: b.bytes,
          mime: b.mime,
          title: 'US-044 vault B',
          docType: 'other',
          petIds: [rexId],
        },
        tr,
      );
      try {
        expect([docA.final.status, docB.final.status]).toEqual(['available', 'available']);
        const done = await runImport(
          suite,
          { target: target(), vaultDocIds: [docA.docId, docB.docId] },
          'vault sources',
        );
        expect(done.created.uploads).toEqual([]); // nothing to upload
        expect(done.view.status).toBe('ready_for_review');
        expect(done.view.files.map((f) => f.source)).toEqual(['vault', 'vault']);
        expect(done.view.files.map((f) => f.docId).sort()).toEqual([docA.docId, docB.docId].sort());
        const review = await mustReview(s, done.importId);
        // The fake extractor keys fixtures by the staging SHA-256, which vault sources have not: content is covered by
        // the real-model run (bedrock.acceptance.test.ts). Here both vault pages are processed.
        expect(review.pages).toHaveLength(2);
        expect(review.pages.map((p) => p.outcome)).toEqual(['done', 'done']);
        expect(review.pages.map((p) => p.fileId).sort()).toEqual(
          done.view.files.map((f) => f.fileId).sort(),
        );
        // Discarding the import keeps the vault documents (US-046, CL-06).
        const latest = await getImport(s, done.importId);
        const gone = await api(s.rt, 'DELETE', `/v1/imports/${done.importId}`, {
          token: token(s),
          headers: { 'if-match': `"v${latest.body.version}"` },
        });
        expect(gone.status).toBe(204);
        for (const id of [docA.docId, docB.docId]) {
          const doc = await api(s.rt, 'GET', `/v1/documents/${id}`, { token: token(s) });
          expect(doc.status).toBe(200);
        }
      } finally {
        await tr.cleanup();
      }
    }),
  );

  it(
    '[US-044] [FR-126] [NFR-012] Infected file and password-protected PDF fail on their own, the other file is processed',
    whenFake(mode, async () => {
      const { s } = suite;
      const files = [
        { name: 'infected.png', mime: 'image/png', bytes: eicarBytes() },
        { name: 'locked.pdf', mime: 'application/pdf', bytes: passwordProtectedPdf() },
        fixture('passport-legacy-rabies.png'),
      ];
      const done = await runImport(suite, { target: target(), files }, 'infected and protected');
      expect(done.view.status).toBe('partially_completed');
      const [bad, locked, ok] = done.view.files;
      expect(bad).toMatchObject({ status: 'failed', reason: 'malware_detected' });
      expect(locked).toMatchObject({ status: 'failed', reason: 'password_protected' });
      expect(ok?.status).toBe('done');
      // The infected file never reached the AI: its file has no pages and no proposal cites it.
      const review = await mustReview(s, done.importId);
      const infectedId = bad?.fileId;
      expect(review.pages.some((p) => p.fileId === infectedId)).toBe(false);
      expect(
        review.proposals.some((p) =>
          Object.values(p.fields).some((f) => f.sources.some((src) => src.fileId === infectedId)),
        ),
      ).toBe(false);
    }),
  );

  it(
    '[US-044] [FR-126] [FR-134] The list shows each import with its deletion date and "not saved"',
    whenFake(mode, async () => {
      if (uploaded === undefined) throw new Error('The five-file import did not run.');
      const res = await listImports(suite.s, 'limit=50');
      expect(res.status).toBe(200);
      const item = res.body.items.find((i) => i.importId === uploaded?.importId);
      expect(item).toMatchObject({ status: 'ready_for_review', fileCount: 5, notSaved: true });
      expect(item?.deletesOn).toBeDefined();
    }),
  );

  it(
    '[US-044] [FR-126] [NFR-010] Unauthorised import status: another user gets "not found" on the import, its review and its pages',
    whenFake(mode, async () => {
      if (uploaded === undefined) throw new Error('The five-file import did not run.');
      fresh ??= await startFreshUser('r7n');
      await sleep(0);
      const other = token(fresh);
      const id = uploaded.importId;
      const fileId = uploaded.fileIds[0] ?? '';
      for (const [method, path] of [
        ['GET', `/v1/imports/${id}`],
        ['GET', `/v1/imports/${id}/review`],
        ['GET', `/v1/imports/${id}/files/${fileId}/pages`],
        ['GET', `/v1/imports/${id}/reminder-proposals`],
      ] as const) {
        const res = await api<{ code?: string }>(fresh.rt, method, path, { token: other });
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(res.body.code).toBe('NOT_FOUND');
      }
      const write = await api(fresh.rt, 'DELETE', `/v1/imports/${id}`, {
        token: other,
        headers: { 'if-match': '"v1"' },
      });
      expect(write.status).toBe(404);
      const mine = await getReview(suite.s, id);
      expect(mine.status).toBe(200);
    }),
  );
});

function recordNote(kind: string, ms: number): void {
  console.info(
    `[T036] ${kind}: ${Math.round(ms / 1000)} s (budget ${IMPORT_POLL_TIMEOUT_MS / 1000} s), reference chip ${CHIP_MIMOSA.slice(-3)}`,
  );
}
