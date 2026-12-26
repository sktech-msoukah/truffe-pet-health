// Tests of the doc-processor dispatcher [FR-056] [NFR-012] (T018).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  processScanned: vi.fn(),
  cropPhoto: vi.fn(),
  processDocumentScanned: vi.fn(),
  processImportScanned: vi.fn(),
}));
vi.mock('./photo.ts', () => ({ processScanned: h.processScanned, cropPhoto: h.cropPhoto }));
vi.mock('./vault.ts', () => ({ processDocumentScanned: h.processDocumentScanned }));
vi.mock('./imports.ts', () => ({
  processImportScanned: h.processImportScanned,
  registerDocProcessorBranches: () => 'doc-processor.branches-registered',
}));
import { handler } from './handler.ts';

const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const PET = '8JDX5K8Q2N3V4W5X6Y7Z8A9BCD';
const PHOTO = '01JFA0P6M3Q8R2S4T6V8W0X2Y4';
const BUCKET = 'truffe-pet-health-dev-documents-123456789012';
const event = (detail: Record<string, unknown> = {}) => ({
  source: 'truffe.av',
  'detail-type': 'ScanCompleted',
  detail: {
    env: 'dev',
    bucket: BUCKET,
    key: `uploads/${SUB}/photos/${PET}/${PHOTO}`,
    status: 'clean',
    engine: 'clamav-1.4',
    dbVersion: 'daily-27000',
    scannedAt: '2026-12-23T10:00:00Z',
    ...detail,
  },
});

beforeEach(() => {
  vi.resetAllMocks();
  process.env.APP_ENV = 'dev';
  process.env.DOCUMENTS_BUCKET = BUCKET;
  h.processScanned.mockResolvedValue('ready');
  h.processDocumentScanned.mockResolvedValue('available');
  h.processImportScanned.mockResolvedValue('prepared');
});

describe('[FR-056] doc-processor handler', () => {
  it('dispatches a photo staging key', async () => {
    expect(await handler(event())).toEqual({ outcome: 'ready' });
    expect(h.processScanned).toHaveBeenCalledWith(
      { sub: SUB, petId: PET, photoId: PHOTO },
      'clean',
      undefined,
    );
  });
  it('ignores a foreign env', async () => {
    expect(
      await handler(
        event({ env: 'prod', bucket: 'truffe-pet-health-prod-documents-123456789012' }),
      ),
    ).toEqual({ ignored: 'foreign_env' });
    expect(h.processScanned).not.toHaveBeenCalled();
  });
  it('ignores a foreign bucket', async () => {
    expect(
      await handler(event({ bucket: 'truffe-pet-health-dev-documents-999999999999' })),
    ).toEqual({ ignored: 'foreign_bucket' });
  });
  it.each([
    `vault/${SUB}/x`,
    `uploads/${SUB}/docs/${PET}/${PHOTO}`,
    `uploads/${SUB}/imports/${PET}/${PHOTO}/extra`,
    `uploads/${SUB}/imports/${PET}`,
    `uploads/${SUB}/photos/${PET}/${PHOTO}/extra`,
  ])('ignores key %s', async (key) => {
    expect(await handler(event({ key }))).toEqual({
      ignored: expect.stringMatching(/foreign_key|invalid/) as string,
    });
    expect(h.processScanned).not.toHaveBeenCalled();
  });
  it('ignores garbage', async () => {
    expect(await handler({ hello: 1 })).toEqual({ ignored: 'invalid_event' });
  });
  it('dispatches the crop invoke and rejects a malformed one', async () => {
    h.cropPhoto.mockResolvedValue({ ok: true, rev: 2 });
    const crop = {
      kind: 'photo-crop',
      sub: SUB,
      petId: PET,
      photoId: PHOTO,
      crop: { left: 0, top: 0, size: 1 },
    };
    expect(await handler(crop)).toEqual({ ok: true, rev: 2 });
    expect(await handler({ ...crop, crop: { left: 2, top: 0, size: 1 } })).toEqual({
      ignored: 'invalid_crop_request',
    });
  });
  it('[FR-114] dispatches a document staging key to the vault branch only', async () => {
    const key = `uploads/${SUB}/docs/${PET}`;
    expect(await handler(event({ key, versionId: 'v-1' }))).toEqual({ outcome: 'available' });
    expect(h.processDocumentScanned).toHaveBeenCalledWith(
      { sub: SUB, docId: PET },
      'clean',
      'v-1',
      undefined,
    );
    expect(h.processScanned).not.toHaveBeenCalled();
  });
  it('[US-042] [FR-119] the document dispatch passes detail.signature; a photo key keeps 3 arguments', async () => {
    const signature = 'Heuristics.Encrypted.PDF';
    await handler(event({ key: `uploads/${SUB}/docs/${PET}`, status: 'infected', signature }));
    expect(h.processDocumentScanned).toHaveBeenCalledWith(
      { sub: SUB, docId: PET },
      'infected',
      undefined,
      signature,
    );
    await handler(event({ status: 'infected', signature }));
    expect(h.processScanned).toHaveBeenCalledWith(
      { sub: SUB, petId: PET, photoId: PHOTO },
      'infected',
      undefined,
    );
  });
  it('[FR-114] a photo key never reaches the vault branch', async () => {
    await handler(event());
    expect(h.processDocumentScanned).not.toHaveBeenCalled();
  });
  it('[NFR-012] ignores a foreign env or bucket on a document key', async () => {
    const key = `uploads/${SUB}/docs/${PET}`;
    expect(
      await handler(
        event({ key, env: 'prod', bucket: 'truffe-pet-health-prod-documents-123456789012' }),
      ),
    ).toEqual({ ignored: 'foreign_env' });
    expect(h.processDocumentScanned).not.toHaveBeenCalled();
  });

  it('[NFR-014] [L-3] an escaping error is logged by name/status/code and rethrown without its message', async () => {
    const arn = `arn:aws:s3:::${BUCKET}/vault/${SUB}/secret-doc/original`;
    h.processDocumentScanned.mockRejectedValue(
      Object.assign(new Error(`User is not authorized to perform s3:GetObject on ${arn}`), {
        name: 'AccessDenied',
        $metadata: { httpStatusCode: 403 },
      }),
    );
    const ev = event({ key: `uploads/${SUB}/docs/${PHOTO}` });
    const err = await handler(ev).catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('DocumentProcessingFailed:AccessDenied');
    expect(JSON.stringify(err)).not.toContain(SUB);
    expect((err as Error).stack ?? '').not.toContain(arn);
  });

  it('[NFR-034] the in-progress signal keeps its type for the async retry', async () => {
    h.processDocumentScanned.mockRejectedValue(
      Object.assign(new Error('document is being processed by another attempt'), {
        name: 'DocumentInProgressError',
      }),
    );
    await expect(handler(event({ key: `uploads/${SUB}/docs/${PHOTO}` }))).rejects.toMatchObject({
      name: 'DocumentInProgressError',
    });
  });

  it('[FR-123] [NFR-012] dispatches an import staging key to the imports branch only, with the signature', async () => {
    const signature = 'Heuristics.Encrypted.PDF';
    const key = `uploads/${SUB}/imports/${PET}/${PHOTO}`;
    expect(await handler(event({ key, status: 'infected', versionId: 'v-9', signature }))).toEqual({
      outcome: 'prepared',
    });
    expect(h.processImportScanned).toHaveBeenCalledWith(
      { sub: SUB, importId: PET, fileId: PHOTO },
      'infected',
      'v-9',
      signature,
    );
    expect(h.processDocumentScanned).not.toHaveBeenCalled();
    expect(h.processScanned).not.toHaveBeenCalled();
  });

  it('[FR-123] [NFR-034] the import in-progress signal keeps its type for the async retry', async () => {
    h.processImportScanned.mockRejectedValue(
      Object.assign(new Error('busy'), { name: 'ImportFileInProgressError' }),
    );
    await expect(
      handler(event({ key: `uploads/${SUB}/imports/${PET}/${PHOTO}` })),
    ).rejects.toMatchObject({ name: 'ImportFileInProgressError' });
  });
});
