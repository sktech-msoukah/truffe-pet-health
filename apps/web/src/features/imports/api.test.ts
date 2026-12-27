import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));
const s3 = vi.hoisted(() => ({ postToPresigned: vi.fn() }));
vi.mock('../../api/documents.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof DocumentsModule>()),
  postToPresigned: s3.postToPresigned,
}));

import type * as ClientModule from '../../api/client.ts';
import type * as DocumentsModule from '../../api/documents.ts';
import { ApiClientError } from '../../api/client.ts';
import {
  CONFIRM_MAX_POSTS,
  ConfirmStillRunningError,
  UPLOAD_CONCURRENCY,
  acceptRemaining,
  confirmImport,
  createImport,
  discardImport,
  fetchImports,
  fetchPageUrls,
  importPollDelay,
  isImportSettled,
  mergeProposalPatch,
  patchImport,
  patchProposal,
  retryImport,
  submitImport,
  uploadImportFiles,
  withRetryAfter,
} from './api.ts';

const IMP = '01JIIIIIIIIIIIIIIIIIIIIIII';
type Call = [string, { method?: string; headers?: Record<string, string>; body?: unknown }];
const callAt = (i: number): Call => client.apiRequest.mock.calls[i]! as Call;

const unavailable = (retryAfterSeconds?: number): ApiClientError =>
  new ApiClientError({
    status: 503,
    code: 'SERVICE_UNAVAILABLE',
    messageKey: 'serviceUnavailable',
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  });

beforeEach(() => {
  client.apiRequest.mockReset();
  s3.postToPresigned.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('imports data layer, requests', () => {
  it('[FR-126] [CL-04] the polling schedule is 3 s for a minute, then 10 s, then stops at 10 minutes', () => {
    expect(importPollDelay(0)).toBe(3000);
    expect(importPollDelay(59_999)).toBe(3000);
    expect(importPollDelay(60_000)).toBe(10_000);
    expect(importPollDelay(599_999)).toBe(10_000);
    expect(importPollDelay(600_000)).toBe(false);
  });

  it('[FR-126] statuses that change by themselves keep the polling alive', () => {
    for (const status of ['draft', 'queued', 'processing', 'confirming'] as const)
      expect(isImportSettled(status), status).toBe(false);
    for (const status of [
      'ready_for_review',
      'partially_completed',
      'failed',
      'confirmed',
    ] as const)
      expect(isImportSettled(status), status).toBe(true);
  });

  it('[FR-123] create sends the Idempotency-Key and the manifest, submit and retry send their own key', async () => {
    client.apiRequest.mockResolvedValue({});
    await createImport({ target: { kind: 'new_pet' }, vaultDocIds: [IMP] }, 'key-1');
    expect(callAt(0)[0]).toBe('/v1/imports');
    expect(callAt(0)[1]).toMatchObject({ method: 'POST', headers: { 'idempotency-key': 'key-1' } });
    await submitImport(IMP, 'key-2');
    expect(callAt(1)[0]).toBe(`/v1/imports/${IMP}/submit`);
    expect(callAt(1)[1].headers).toEqual({ 'idempotency-key': 'key-2' });
    await retryImport(IMP, 'key-3');
    expect(callAt(2)[0]).toBe(`/v1/imports/${IMP}/retry`);
    expect(callAt(2)[1].headers).toEqual({ 'idempotency-key': 'key-3' });
  });

  it('[FR-132] patch and discard of an import carry If-Match with the import version', async () => {
    client.apiRequest.mockResolvedValue(undefined);
    await patchImport(IMP, 3, { keepOriginals: true });
    expect(callAt(0)[1]).toMatchObject({ method: 'PATCH', headers: { 'if-match': '"v3"' } });
    await discardImport(IMP, 4);
    expect(callAt(1)[1]).toMatchObject({ method: 'DELETE', headers: { 'if-match': '"v4"' } });
    await acceptRemaining(IMP, 5);
    expect(callAt(2)[0]).toBe(`/v1/imports/${IMP}/accept-remaining`);
    expect(callAt(2)[1].headers).toEqual({ 'if-match': '"v5"' });
  });

  it('[FR-144] a proposal patch carries If-Match with the proposal version', async () => {
    client.apiRequest.mockResolvedValue({});
    await patchProposal(IMP, 'PROP', 7, { decision: 'accepted' });
    expect(callAt(0)[0]).toBe(`/v1/imports/${IMP}/proposals/PROP`);
    expect(callAt(0)[1]).toMatchObject({ method: 'PATCH', headers: { 'if-match': '"v7"' } });
  });

  it('[FR-137] the list and page-URL requests build their query and path', async () => {
    client.apiRequest.mockResolvedValue({});
    await fetchImports({ limit: 20, cursor: 'c1' });
    expect(callAt(0)[0]).toBe('/v1/imports?limit=20&cursor=c1');
    await fetchImports();
    expect(callAt(1)[0]).toBe('/v1/imports');
    await fetchPageUrls(IMP, 'FILE');
    expect(callAt(2)[0]).toBe(`/v1/imports/${IMP}/files/FILE/pages`);
  });

  it('[NFR-002] a 503 with Retry-After is resumed after the wait, at most 3 times, never beyond', async () => {
    vi.useFakeTimers();
    const call = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(unavailable(2))
      .mockResolvedValueOnce('ok');
    const done = withRetryAfter(call);
    await vi.advanceTimersByTimeAsync(1999);
    expect(call).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(done).resolves.toBe('ok');

    const always = vi.fn<() => Promise<string>>().mockRejectedValue(unavailable(1));
    const failing = withRetryAfter(always);
    const assertion = expect(failing).rejects.toBeInstanceOf(ApiClientError);
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(always).toHaveBeenCalledTimes(4);
  });

  it('[NFR-002] a 503 without Retry-After, or another error, is thrown at once', async () => {
    const noHeader = vi.fn().mockRejectedValue(unavailable());
    await expect(withRetryAfter(noHeader)).rejects.toBeInstanceOf(ApiClientError);
    expect(noHeader).toHaveBeenCalledTimes(1);
  });
});

describe('imports data layer, upload to S3', () => {
  const form = (index: number) => ({
    fileId: `F${String(index)}`,
    index,
    upload: {
      url: 'https://s3.example/bucket',
      fields: { key: `k${String(index)}` },
      expiresAt: '2099-01-01T00:00:00Z',
    },
  });

  it('[FR-123] [CL-04] each file is posted with its own form and progress, at most 3 at a time', async () => {
    let active = 0;
    let peak = 0;
    s3.postToPresigned.mockImplementation(
      async (_form: unknown, _file: unknown, o: { onProgress?: (f: number) => void }) => {
        active += 1;
        peak = Math.max(peak, active);
        o.onProgress?.(0.5);
        await Promise.resolve();
        await Promise.resolve();
        active -= 1;
      },
    );
    const uploads = [0, 1, 2, 3, 4].map(form);
    const files = uploads.map((u) => new Blob([`f${String(u.index)}`]));
    const progress: [string, number][] = [];
    const result = await uploadImportFiles(uploads, files, {
      onProgress: (id, f) => progress.push([id, f]),
    });
    expect(result.failed).toEqual([]);
    expect(s3.postToPresigned).toHaveBeenCalledTimes(5);
    expect(peak).toBeLessThanOrEqual(UPLOAD_CONCURRENCY);
    expect(progress).toContainEqual(['F4', 0.5]);
    expect(s3.postToPresigned.mock.calls[2]![0]).toBe(uploads[2]!.upload);
    expect(s3.postToPresigned.mock.calls[2]![1]).toBe(files[2]);
  });

  it('[FR-126] a failed post is reported, the other files still go', async () => {
    s3.postToPresigned
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(undefined);
    const done: string[] = [];
    const result = await uploadImportFiles(
      [0, 1, 2].map(form),
      [new Blob(['a']), new Blob(['b']), new Blob(['c'])],
      {
        onFileDone: (id, error) => done.push(error ? `${id}!` : id),
      },
    );
    expect(result.failed.map((f) => f.fileId)).toEqual(['F1']);
    expect(done.sort()).toEqual(['F0', 'F1!', 'F2']);
  });
});

describe('imports data layer, confirm loop', () => {
  it('[FR-143] [CL-23] re-posts while the server answers confirming, with a new key each time, until confirmed', async () => {
    vi.useFakeTimers();
    client.apiRequest
      .mockResolvedValueOnce({ status: 'confirming', progress: { done: 1, total: 4 } })
      .mockResolvedValueOnce({ status: 'confirming', progress: { done: 3, total: 4 } })
      .mockResolvedValueOnce({ status: 'confirmed', createdRecords: 4 });
    const seen: number[] = [];
    const done = confirmImport(
      IMP,
      { disc3: true },
      { onProgress: (r) => seen.push(r.progress?.done ?? -1) },
    );
    await vi.advanceTimersByTimeAsync(2000);
    await expect(done).resolves.toMatchObject({ status: 'confirmed', createdRecords: 4 });
    expect(client.apiRequest).toHaveBeenCalledTimes(3);
    const keys = client.apiRequest.mock.calls.map(
      (c) => (c as Call)[1].headers?.['idempotency-key'],
    );
    expect(new Set(keys).size).toBe(3);
    expect(callAt(0)[1]).toMatchObject({ method: 'POST', body: { disc3: true } });
    expect(seen).toEqual([1, 3, -1]);
  });

  it('[FR-143] the posts are 1 s apart', async () => {
    vi.useFakeTimers();
    client.apiRequest
      .mockResolvedValueOnce({ status: 'confirming' })
      .mockResolvedValueOnce({ status: 'confirmed' });
    const done = confirmImport(IMP, { disc3: true });
    await vi.advanceTimersByTimeAsync(999);
    expect(client.apiRequest).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(client.apiRequest).toHaveBeenCalledTimes(2);
  });

  it('[FR-143] stops after 20 posts with ConfirmStillRunningError (the status screen takes over)', async () => {
    vi.useFakeTimers();
    client.apiRequest.mockResolvedValue({ status: 'confirming', progress: { done: 2, total: 9 } });
    const done = confirmImport(IMP, { disc3: true });
    const assertion = expect(done).rejects.toBeInstanceOf(ConfirmStillRunningError);
    await vi.advanceTimersByTimeAsync(CONFIRM_MAX_POSTS * 1000);
    await assertion;
    expect(client.apiRequest).toHaveBeenCalledTimes(CONFIRM_MAX_POSTS);
  });

  it('[FR-143] an error answer ends the loop and is thrown', async () => {
    client.apiRequest.mockRejectedValue(
      new ApiClientError({
        status: 409,
        code: 'RESOURCE_READ_ONLY',
        messageKey: 'readOnly',
        details: { reason: 'review_incomplete' },
      }),
    );
    await expect(confirmImport(IMP, { disc3: true })).rejects.toMatchObject({ status: 409 });
    expect(client.apiRequest).toHaveBeenCalledTimes(1);
  });
});

describe('imports data layer, proposal patch merge', () => {
  it('[FR-144] edits merge (last wins per field), decisions keep the last one', () => {
    expect(
      mergeProposalPatch(
        { edits: { product: 'A', batch: '1' }, decision: 'accepted' },
        { edits: { product: 'B' }, decision: 'rejected' },
      ),
    ).toEqual({ edits: { product: 'B', batch: '1' }, decision: 'rejected' });
  });

  it('[FR-138] acknowledge then unacknowledge of one field keeps the last action only', () => {
    expect(
      mergeProposalPatch({ acknowledge: ['date', 'batch'] }, { unacknowledge: ['date'] }),
    ).toEqual({ acknowledge: ['batch'], unacknowledge: ['date'] });
    expect(mergeProposalPatch({ unacknowledge: ['date'] }, { acknowledge: ['date'] })).toEqual({
      acknowledge: ['date'],
    });
  });

  it('[FR-141] document-value choices union and the vet contact choice merges', () => {
    expect(
      mergeProposalPatch(
        { useDocumentValue: ['name'], vetContact: { createContact: true } },
        { useDocumentValue: ['name', 'breed'], vetContact: { chosenContactId: null } },
      ),
    ).toEqual({
      useDocumentValue: ['name', 'breed'],
      vetContact: { createContact: true, chosenContactId: null },
    });
  });
});
