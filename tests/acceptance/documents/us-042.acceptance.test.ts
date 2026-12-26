import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { eicarBytes } from '../pets/helpers.ts';
import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  MB,
  MAX_FILE_BYTES,
  UPLOAD_PACE_MS,
  docTracker,
  docxBytes,
  downloadUrl,
  expiresOf,
  fetchBytes,
  fixedPet,
  getUsage,
  hasMetadata,
  issuesOf,
  jpegBytes,
  listDocs,
  listNotifications,
  noisyJpegBytes,
  passwordProtectedPdf,
  pathOf,
  pdfBytes,
  pollUntil,
  readStorageCounter,
  requestUploads,
  s3VersionsUnder,
  sleep,
  stagingKeyOf,
  startMain,
  todayOf,
  uploadAndWaitAll,
  uploadOne,
  viewUrls,
  writeStorageCounter,
  type DocTracker,
  type PetsSuite,
} from './helpers.ts';

/**
 * [US-042] [FR-114] [FR-115] [FR-119] [FR-120] [NFR-001] [NFR-012] [NFR-021] The document vault, on dev (T029).
 * Opt-in: RUN_ACCEPTANCE=1. Main user of the run, dog "Rex" and cat "Mina" found or created by name and never deleted.
 * Real uploads through the presigned POST, polled <= 3 min per document. Every document is deleted at the end.
 * The infected file is built ONLY by `eicarBytes()`. Needs the AWS CLI profile of the operator (S3 versions, COUNTERS).
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T029] US-042 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-042 acceptance (dev)', { timeout: 600_000 }, () => {
  let s: PetsSuite;
  let docs: DocTracker;
  let rexId = '';
  const today = todayOf();

  beforeAll(async () => {
    s = await startMain('r6d');
    docs = docTracker(s);
    rexId = await fixedPet(s, 'Rex');
  });
  afterAll(async () => {
    await docs?.cleanup();
  });

  it('[US-042] [FR-114] [FR-115] Upload: 3 photos typed "permit or official proof" for Rex appear in his documents with their type and date', async () => {
    const files = await uploadAndWaitAll(
      s,
      await Promise.all(
        [1, 2, 3].map(async (n) => ({
          bytes: await jpegBytes(),
          mime: 'image/jpeg',
          title: `Attestation ${n}`,
          docType: 'official_proof' as const,
          docDate: today,
          petIds: [rexId],
        })),
      ),
      docs,
    );
    expect(files.map((f) => f.final.status)).toEqual(['available', 'available', 'available']);
    const list = await listDocs(s, { petId: rexId, types: 'official_proof' });
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    for (const f of files) {
      const item = list.body.items.find((d) => d.docId === f.docId);
      expect(item, `document ${f.docId} in Rex's documents`).toBeDefined();
      expect(item).toMatchObject({
        docType: 'official_proof',
        docDate: today,
        status: 'available',
        mime: 'image/jpeg',
        petIds: [rexId],
      });
      expect(item?.thumbUrl).toBeTypeOf('string');
    }
    expect(files.map((f) => f.final.title).sort()).toEqual([
      'Attestation 1',
      'Attestation 2',
      'Attestation 3',
    ]);
  });

  it('[US-042] [FR-114] Each file is one document, and an account-level document is in "All documents" and in no pet\'s documents', async () => {
    const one = await uploadOne(
      s,
      {
        bytes: await jpegBytes(),
        mime: 'image/jpeg',
        title: 'Contrat assurance',
        docType: 'insurance_certificate',
        petIds: [],
      },
      docs,
    );
    expect(one.final.status).toBe('available');
    expect(one.final.petIds).toEqual([]);
    const all = await listDocs(s, { limit: 100 });
    expect(all.body.items.some((d) => d.docId === one.docId)).toBe(true);
    const rex = await listDocs(s, { petId: rexId, limit: 100 });
    expect(rex.body.items.some((d) => d.docId === one.docId)).toBe(false);
  });

  it('[US-042] [FR-119] Rejected file: a .docx renamed .pdf and a password-protected PDF are rejected with their reason and are never served', async () => {
    const [docx, locked] = await uploadAndWaitAll(
      s,
      [
        { bytes: docxBytes(), mime: 'application/pdf', title: 'Faux PDF', petIds: [rexId] },
        {
          bytes: passwordProtectedPdf(),
          mime: 'application/pdf',
          title: 'PDF protege',
          petIds: [rexId],
        },
      ],
      docs,
    );
    expect(docx?.final).toMatchObject({ status: 'rejected', reason: 'unsupported_format' });
    expect(locked?.final).toMatchObject({ status: 'rejected', reason: 'password_protected' });
    for (const f of [docx, locked]) {
      expect((await downloadUrl(s, f?.docId ?? '')).status).toBe(409);
      expect((await viewUrls(s, f?.docId ?? '')).status).toBe(409);
    }
  });

  it('[US-042] [FR-114] Too large / too many: an 11 MB file and 11 files are refused at the request with the applicable limit', async () => {
    const big = await requestUploads(s, [
      {
        mime: 'application/pdf',
        sizeBytes: 11 * MB,
        title: 'Trop gros',
        docType: 'other',
        petIds: [rexId],
      },
    ]);
    expect(big.status, JSON.stringify(big.body)).toBe(400);
    const tooBig = issuesOf(big.body).find((i) => i.code === 'file_too_large');
    expect(tooBig, JSON.stringify(big.body)).toBeDefined();
    expect(pathOf(tooBig as never)).toContain('sizeBytes');
    expect(tooBig?.params?.max).toBe(MAX_FILE_BYTES);

    const many = await requestUploads(
      s,
      Array.from({ length: 11 }, (_, i) => ({
        mime: 'image/jpeg',
        sizeBytes: 1000,
        title: `Fichier ${i + 1}`,
        docType: 'other' as const,
        petIds: [rexId],
      })),
    );
    expect(many.status, JSON.stringify(many.body)).toBe(400);
    const tooMany = issuesOf(many.body).find((i) => i.code === 'too_many_files');
    expect(tooMany, JSON.stringify(many.body)).toBeDefined();
    expect(tooMany?.params?.max).toBe(10);

    const empty = await requestUploads(s, [
      { mime: 'image/jpeg', sizeBytes: 0, title: 'Vide', docType: 'other', petIds: [rexId] },
    ]);
    expect(empty.status).toBe(400);
    expect(issuesOf(empty.body).some((i) => i.code === 'empty_file')).toBe(true);
  });

  it('[US-042] [FR-120] [NFR-034] Quota: with 2 MB left, a 5 MB file is refused and the usage is shown; the saved counter is restored', async () => {
    const usage = await getUsage(s);
    expect(usage.status).toBe(200);
    const quota = usage.body.quotaBytes;
    expect(quota).toBeGreaterThan(5 * MB);
    const saved = await readStorageCounter(s);
    const set = quota - 2 * MB;
    try {
      await writeStorageCounter(s, set);
      const shown = await pollUntil(
        'usage reflects the counter',
        async () => {
          const u = await getUsage(s);
          return u.body.usedBytes === set ? u.body : undefined;
        },
        15_000,
        1_000,
      );
      expect(shown.quotaBytes).toBe(quota);
      const res = await requestUploads(s, [
        {
          mime: 'application/pdf',
          sizeBytes: 5 * MB,
          title: 'Cinq Mo',
          docType: 'other',
          petIds: [rexId],
        },
      ]);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.code).toBe('LIMIT_REACHED');
      expect(res.body.details).toMatchObject({
        limit: 'storage_quota',
        usedBytes: set,
        quotaBytes: quota,
      });
    } finally {
      await writeStorageCounter(s, saved);
    }
    expect(await readStorageCounter(s)).toBe(saved);
  });

  it('[US-042] [FR-119] [NFR-012] Infected file: the EICAR test file is rejected, a notification is created, the staging version is gone and the file is never served', async () => {
    const one = await uploadOne(
      s,
      { bytes: eicarBytes(), mime: 'application/pdf', title: 'Test antivirus', petIds: [rexId] },
      docs,
    );
    expect(one.final).toMatchObject({ status: 'rejected', reason: 'infected' });
    const note = await pollUntil(
      'document_rejected notification',
      async () => {
        const res = await listNotifications(s, 50);
        return res.body.items.find(
          (n) => n.type === 'document_rejected' && n.params.docId === one.docId,
        );
      },
      30_000,
      2_000,
    );
    expect(note.params.reason).toBe('infected');
    expect((await downloadUrl(s, one.docId)).status).toBe(409);
    expect((await viewUrls(s, one.docId)).status).toBe(409);
    const left = await pollUntil(
      'staging version removed',
      async () => {
        const versions = await s3VersionsUnder(s, one.bucket, stagingKeyOf(s, one.docId));
        return versions.length === 0 ? true : undefined;
      },
      60_000,
      5_000,
    );
    expect(left).toBe(true);
  });

  it('[US-042] [FR-119] [NFR-021] Location removed from photos: the stored original and every rendition carry no EXIF or GPS', async () => {
    const input = await jpegBytes(true);
    expect(hasMetadata(input), 'the fixture itself must carry EXIF').toBe(true);
    const one = await uploadOne(
      s,
      { bytes: input, mime: 'image/jpeg', title: 'Photo GPS', petIds: [rexId] },
      docs,
    );
    expect(one.final.status).toBe('available');
    const dl = await downloadUrl(s, one.docId);
    expect(dl.status).toBe(200);
    const original = await fetchBytes(dl.body.url);
    expect(original.status).toBe(200);
    expect(hasMetadata(original.bytes), 'stored original has no EXIF').toBe(false);
    const view = await viewUrls(s, one.docId);
    expect(view.status).toBe(200);
    for (const page of view.body.pages) {
      const got = await fetchBytes(page.url);
      expect(got.status).toBe(200);
      expect(hasMetadata(got.bytes), `page ${page.n} has no EXIF`).toBe(false);
    }
    const thumbUrl = (await listDocs(s, { ids: one.docId })).body.items[0]?.thumbUrl;
    expect(thumbUrl).toBeTypeOf('string');
    const thumb = await fetchBytes(thumbUrl ?? '');
    expect(thumb.status).toBe(200);
    expect(hasMetadata(thumb.bytes), 'thumbnail has no EXIF').toBe(false);
    expect(expiresOf(dl.body.url)).toBe(300);
  });

  it('[US-042] [FR-114] [FR-119] More than 20 pages: a 21-page PDF is rejected with "too_many_pages"', async () => {
    const one = await uploadOne(
      s,
      {
        bytes: await pdfBytes(21, 'long'),
        mime: 'application/pdf',
        title: 'PDF long',
        petIds: [rexId],
      },
      docs,
    );
    expect(one.final).toMatchObject({ status: 'rejected', reason: 'too_many_pages' });
  });

  it('[US-042] [FR-120] Usage shown: used bytes and the quota are exposed', async () => {
    const usage = await getUsage(s);
    expect(usage.status).toBe(200);
    expect(usage.body.usedBytes).toBeGreaterThan(0);
    expect(usage.body.quotaBytes).toBeGreaterThan(usage.body.usedBytes);
  });

  it('[US-042] [FR-114] [NFR-001] SC-006-002: a 1 MB JPEG and a 3-page PDF become available within 3 minutes of the S3 upload (timings recorded)', async () => {
    await sleep(UPLOAD_PACE_MS);
    const jpeg = await noisyJpegBytes();
    const pdf = await pdfBytes(3, 'timing');
    const [img, doc] = await uploadAndWaitAll(
      s,
      [
        { bytes: jpeg, mime: 'image/jpeg', title: 'Photo 1 Mo', petIds: [rexId] },
        { bytes: pdf, mime: 'application/pdf', title: 'PDF 3 pages', petIds: [rexId] },
      ],
      docs,
    );
    console.info(
      `[T029] SC-006-002 jpeg ${Math.round(jpeg.length / 1024)} KB: ${img?.ms} ms, pdf 3 pages: ${doc?.ms} ms (warm target 90 s, cold 180 s)`,
    );
    expect(img?.final.status).toBe('available');
    expect(doc?.final.status).toBe('available');
    expect(doc?.final.pages).toBe(3);
    expect(img?.ms).toBeLessThanOrEqual(180_000);
    expect(doc?.ms).toBeLessThanOrEqual(180_000);
  });
});
