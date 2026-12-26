import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  READ_P95_BUDGET_MS,
  api,
  deleteDoc,
  docTracker,
  downloadUrl,
  expiresOf,
  fetchBytes,
  fixedPet,
  getDoc,
  getRecord,
  getUsage,
  ifMatch,
  jpegBytes,
  linkDoc,
  listDocs,
  measureRead,
  pdfBytes,
  plus,
  pollUntil,
  requestUploads,
  sleep,
  startMain,
  todayOf,
  token,
  tracker,
  unlinkDoc,
  uploadOne,
  viewUrls,
  type DocTracker,
  type PetsSuite,
  type Tracker,
} from './helpers.ts';

/**
 * [US-043] [FR-116] [FR-117] [FR-118] [FR-121] [NFR-001] [NFR-012] View, link and delete documents, on dev (T029).
 * Opt-in: RUN_ACCEPTANCE=1. Main user, dog "Rex" (found or created by name, never deleted). The cross-account step needs
 * ACCEPTANCE_USER_B_TOKEN (another account) and is skipped without it. RUN_SLOW=1 adds the real expiry (5 min 10 s).
 * Records (005 vaccinations) and documents created here are deleted at the end.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T029] US-043 acceptance skipped: set RUN_ACCEPTANCE=1.');
const tokenB = process.env.ACCEPTANCE_USER_B_TOKEN?.trim();
const slow = process.env.RUN_SLOW === '1';

describe.skipIf(!enabled)('US-043 acceptance (dev)', { timeout: 600_000 }, () => {
  let s: PetsSuite;
  let t: Tracker;
  let docs: DocTracker;
  let rexId = '';
  let pdfId = '';
  let pdfBytesSent: Buffer;
  let photoId = '';
  const today = todayOf();

  const vaccination = (): Record<string, unknown> => ({
    category: 'vaccination',
    date: plus(today, -300),
    valences: ['rabies'],
    product: 'Nobivac',
    batch: 'DOC43',
    validUntil: plus(today, 400),
    booster: null,
  });

  beforeAll(async () => {
    s = await startMain('r6e');
    t = tracker(s);
    docs = docTracker(s);
    rexId = await fixedPet(s, 'Rex');
    pdfBytesSent = await pdfBytes(3, 'viewer');
    const pdf = await uploadOne(
      s,
      {
        bytes: pdfBytesSent,
        mime: 'application/pdf',
        title: 'Carnet 3 pages',
        docType: 'vaccination_record',
        petIds: [rexId],
      },
      docs,
    );
    expect(pdf.final.status).toBe('available');
    pdfId = pdf.docId;
    const photo = await uploadOne(
      s,
      {
        bytes: await jpegBytes(),
        mime: 'image/jpeg',
        title: 'Photo carnet de vaccination',
        docType: 'vaccination_record',
        petIds: [rexId],
      },
      docs,
    );
    expect(photo.final.status).toBe('available');
    photoId = photo.docId;
  });
  afterAll(async () => {
    await t?.cleanup();
    await docs?.cleanup();
  });

  it('[US-043] [FR-116] [FR-121] View and download: a 3-page PDF gives 3 page addresses and its original, all valid 300 s', async () => {
    const view = await viewUrls(s, pdfId);
    expect(view.status, JSON.stringify(view.body)).toBe(200);
    expect(view.headers.get('cache-control')).toContain('no-store');
    expect(view.body.kind).toBe('pdf');
    expect(view.body.pages.map((p) => p.n)).toEqual([1, 2, 3]);
    for (const page of view.body.pages) {
      expect(expiresOf(page.url)).toBe(300);
      const got = await fetchBytes(page.url);
      expect(got.status).toBe(200);
      expect(got.bytes.length).toBeGreaterThan(0);
    }
    const dl = await downloadUrl(s, pdfId);
    expect(dl.status, JSON.stringify(dl.body)).toBe(200);
    expect(dl.headers.get('cache-control')).toContain('no-store');
    expect(expiresOf(dl.body.url)).toBe(300);
    expect(dl.body.mime).toBe('application/pdf');
    const original = await fetchBytes(dl.body.url);
    expect(original.status).toBe(200);
    expect(original.bytes.equals(pdfBytesSent)).toBe(true);
  });

  it('[US-043] [FR-121] Access control: a download address with a tampered expiry is refused by S3 (403)', async () => {
    const dl = await downloadUrl(s, pdfId);
    expect(dl.status).toBe(200);
    const url = new URL(dl.body.url);
    url.searchParams.set('X-Amz-Expires', '3000');
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    expect(res.status).toBe(403);
  });

  it('[US-043] [FR-121] Access control: another user gets 404 on the download, view and metadata routes of my document', async () => {
    if (tokenB === undefined || tokenB === '') {
      console.warn('[T029] US-043 cross-account step skipped: set ACCEPTANCE_USER_B_TOKEN.');
      return;
    }
    for (const path of [
      `/v1/documents/${pdfId}`,
      `/v1/documents/${pdfId}/download`,
      `/v1/documents/${pdfId}/view`,
    ]) {
      const res = await api(s.rt, 'GET', path, { token: tokenB });
      expect(res.status, path).toBe(404);
    }
  });

  it('[US-043] [FR-121] [NFR-012] Unscanned file never served: a document still pending_upload answers 409 on view and download, and is deleted at once', async () => {
    const res = await requestUploads(s, [
      {
        mime: 'image/jpeg',
        sizeBytes: 1000,
        title: 'Jamais envoye',
        docType: 'other',
        petIds: [rexId],
      },
    ]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const docId = res.body.documents[0]?.docId ?? '';
    docs.track(docId);
    expect(res.body.documents[0]?.status).toBe('pending_upload');
    expect((await downloadUrl(s, docId)).status).toBe(409);
    expect((await viewUrls(s, docId)).status).toBe(409);
    expect((await deleteDoc(s, docId)).status).toBe(204);
    expect((await getDoc(s, docId)).status).toBe(404);
  });

  it('[US-043] [FR-115] Edit details: a second save with a stale version is refused with the conflict', async () => {
    const first = await getDoc(s, photoId);
    expect(first.status).toBe(200);
    const ok = await api(s.rt, 'PATCH', `/v1/documents/${photoId}`, {
      token: token(s),
      body: { title: 'Photo carnet (renommee)', docType: 'vaccination_record' },
      headers: ifMatch(first.body.version),
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const stale = await api<{ code?: string }>(s.rt, 'PATCH', `/v1/documents/${photoId}`, {
      token: token(s),
      body: { title: 'Autre appareil' },
      headers: ifMatch(first.body.version),
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
  });

  it('[US-043] [FR-117] Link: the booklet photo linked to a vaccination is shown by the record, and the record by the document', async () => {
    const rec = await t.createOk(rexId, vaccination());
    expect(rec.documents).toEqual([]);
    const link = await linkDoc(s, rexId, rec.recordId, photoId);
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    expect((await linkDoc(s, rexId, rec.recordId, photoId)).status, 'idempotent').toBe(200);
    const got = await getRecord(s, rexId, rec.recordId);
    expect(got.body.documents).toHaveLength(1);
    expect(got.body.documents[0]).toMatchObject({ docId: photoId, status: 'available' });
    const doc = await getDoc(s, photoId);
    expect(doc.body.linkedRecords).toEqual([
      expect.objectContaining({
        petId: rexId,
        recordId: rec.recordId,
        category: 'vaccination',
        date: rec.date,
      }),
    ]);
    expect(doc.body.linkedRecords[0]?.title).toBeTypeOf('string');

    // Unlink: neither shows the other and the document stays in the vault.
    expect((await unlinkDoc(s, rexId, rec.recordId, photoId)).status).toBe(204);
    expect((await getRecord(s, rexId, rec.recordId)).body.documents).toEqual([]);
    expect((await getDoc(s, photoId)).body.linkedRecords).toEqual([]);
    expect((await getDoc(s, photoId)).status).toBe(200);
  });

  it('[US-043] [FR-117] [FR-082] Deleting a record keeps the document in the vault, which no longer lists that record', async () => {
    const rec = await t.createOk(rexId, vaccination());
    expect((await linkDoc(s, rexId, rec.recordId, pdfId)).status).toBe(200);
    const fresh = await getRecord(s, rexId, rec.recordId);
    const del = await api(s.rt, 'DELETE', `/v1/pets/${rexId}/records/${rec.recordId}`, {
      token: token(s),
      headers: ifMatch(fresh.body.version),
    });
    expect(del.status, JSON.stringify(del.body)).toBe(204);
    const doc = await pollUntil(
      'document no longer lists the deleted record',
      async () => {
        const d = await getDoc(s, pdfId);
        return d.status === 200 && d.body.linkedRecords.every((r) => r.recordId !== rec.recordId)
          ? d.body
          : undefined;
      },
      15_000,
      1_000,
    );
    expect(doc.status).toBe('available');
  });

  it('[US-043] [FR-118] [FR-117] Delete: the photo disappears, the vaccination keeps its data and shows no linked document, and the usage decreases', async () => {
    const rec = await t.createOk(rexId, vaccination());
    const extra = await uploadOne(
      s,
      {
        bytes: await jpegBytes(),
        mime: 'image/jpeg',
        title: 'Photo a supprimer',
        docType: 'vaccination_record',
        petIds: [rexId],
      },
      docs,
    );
    expect(extra.final.status).toBe('available');
    expect((await linkDoc(s, rexId, rec.recordId, extra.docId)).status).toBe(200);
    const size = extra.final.sizeBytes ?? 0;
    expect(size).toBeGreaterThan(0);
    const before = await pollUntil(
      'usage includes the photo',
      async () => {
        const u = await getUsage(s);
        return u.body.usedBytes >= size ? u.body.usedBytes : undefined;
      },
      15_000,
      1_000,
    );
    const del = await deleteDoc(s, extra.docId);
    expect(del.status, JSON.stringify(del.body)).toBe(204);
    expect((await getDoc(s, extra.docId)).status).toBe(404);
    const list = await listDocs(s, { petId: rexId, limit: 100 });
    expect(list.body.items.some((d) => d.docId === extra.docId)).toBe(false);
    const got = await getRecord(s, rexId, rec.recordId);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ category: 'vaccination', batch: 'DOC43', date: rec.date });
    expect(got.body.documents).toEqual([]);
    const after = await pollUntil(
      'usage decreased',
      async () => {
        const u = await getUsage(s);
        return u.body.usedBytes <= before - size ? u.body.usedBytes : undefined;
      },
      15_000,
      1_000,
    );
    expect(after).toBeLessThanOrEqual(before - size);
  });

  it('[US-043] [FR-116] [FR-121] [NFR-001] SC-006-003: the document read routes answer within the p95 budget when warm', async () => {
    const budget = READ_P95_BUDGET_MS;
    const routes: [string, () => ReturnType<typeof listDocs>][] = [
      ['GET /v1/documents', () => listDocs(s, { petId: rexId })],
      ['GET /v1/documents/{docId}', () => getDoc(s, pdfId) as never],
      ['GET /v1/documents/{docId}/view', () => viewUrls(s, pdfId) as never],
      ['GET /v1/documents/{docId}/download', () => downloadUrl(s, pdfId) as never],
    ];
    for (const [route, call] of routes) {
      const value = await measureRead(route, call);
      expect(value, `${route} p95`).toBeLessThanOrEqual(budget);
    }
  });

  it.skipIf(!slow)(
    '[US-043] [FR-121] RUN_SLOW: a download address older than its validity period no longer works (waits 5 min 10 s)',
    { timeout: 420_000 },
    async () => {
      const dl = await downloadUrl(s, pdfId);
      expect(dl.status).toBe(200);
      expect((await fetchBytes(dl.body.url)).status).toBe(200);
      await sleep(5 * 60_000 + 10_000);
      const expired = await fetch(dl.body.url, { signal: AbortSignal.timeout(30_000) });
      expect(expired.status).toBe(403);
    },
  );
});
