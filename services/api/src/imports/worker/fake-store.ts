// In-memory stand-in of the repository functions the worker uses (tests only). Same semantics as `repository.ts`: the claim
// condition (queued, or processing with an expired lease or the same request id, and `continuation <= c`), the run-state
// re-read, the `PAGE#` and `PROP#` writes, the finalise flags and the quota counters.
/* eslint-disable @typescript-eslint/explicit-module-boundary-types -- test double mirroring repository signatures */
import type { PlainItem } from '../../platform/ddb-errors.ts';
import type { RunState } from '../repository.ts';

export interface Store {
  meta: PlainItem;
  files: PlainItem[];
  pages: Map<string, PlainItem>;
  proposals: Map<string, PlainItem>;
  quota: { counted: number; committed: number; pages: number };
  spend: { costMicroUsd: number; pagesBilled: number; modelId: string }[];
  progress: number;
  /** Runs `hook` after the n-th `putPageResult` (discard races). */
  afterPut?: (n: number) => void;
  /** Runs after `replaceProposals` (a discard that lands during the proposal write). */
  afterReplace?: () => void;
  puts: number;
  deletes: string[];
  finalised: PlainItem[];
}

const state: { s: Store } = { s: undefined as unknown as Store };

export const IMPORT_ID = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
export const SUB = '11111111-2222-4333-8444-555555555555';
export const NOW = new Date('2026-12-26T10:00:00.000Z');

export function file(index: number, sha: string, pages = 1, extra: PlainItem = {}): PlainItem {
  const id = `0000000000000000000000000${index}`.slice(-26);
  return {
    PK: `IMPORT#${IMPORT_ID}`,
    SK: `FILE#${id}`,
    index,
    source: 'upload',
    status: 'queued',
    pages,
    sourceSha256: sha,
    ...extra,
  };
}

export const fileIdOf = (f: PlainItem): string => String(f.SK).replace('FILE#', '');

export function resetStore(files: PlainItem[], metaExtra: PlainItem = {}): Store {
  state.s = {
    meta: {
      PK: `IMPORT#${IMPORT_ID}`,
      SK: 'META',
      entityType: 'Import',
      ownerId: SUB,
      status: 'queued',
      target: { kind: 'new_pet' },
      fileCount: files.length,
      filesPending: 0,
      processor: 'fake',
      modelId: 'eu.amazon.nova-lite-v1:0',
      promptVersion: 'p1',
      quotaMonth: '2026-12',
      createdAt: '2026-12-26T09:00:00.000Z',
      submittedAt: '2026-12-26T09:01:00.000Z',
      version: 2,
      ...metaExtra,
    },
    files,
    pages: new Map(),
    proposals: new Map(),
    quota: { counted: 1, committed: 0, pages: 0 },
    spend: [],
    progress: 0,
    puts: 0,
    deletes: [],
    finalised: [],
  };
  return state.s;
}

export const store = (): Store => state.s;

const meta = (): PlainItem => state.s.meta;

export const storeFunctions = {
  claimRun: (input: { importId: string; requestId: string; continuation: number; now: Date }) => {
    const m = meta();
    const lease = typeof m.leaseUntil === 'string' ? m.leaseUntil : undefined;
    const ok =
      (m.status === 'queued' ||
        (m.status === 'processing' &&
          ((lease !== undefined && lease < input.now.toISOString()) ||
            m.workerRequestId === input.requestId))) &&
      (m.continuation === undefined || Number(m.continuation) <= input.continuation);
    if (!ok) return Promise.resolve({ outcome: 'not_claimed' as const, current: { ...m } });
    Object.assign(m, {
      status: 'processing',
      workerRequestId: input.requestId,
      leaseUntil: new Date(input.now.getTime() + 16 * 60_000).toISOString(),
      continuation: input.continuation,
      lastProgressAt: input.now.toISOString(),
    });
    return Promise.resolve({ outcome: 'claimed' as const, meta: { ...m } });
  },
  getImportDetail: (_sub: string, _id: string) =>
    Promise.resolve({ meta: { ...meta() }, files: state.s.files.map((f) => ({ ...f })) }),
  readRunState: (): Promise<RunState> =>
    Promise.resolve({
      exists: true,
      status: meta().status as NonNullable<RunState['status']>,
      ...(typeof meta().workerRequestId === 'string' && {
        workerRequestId: meta().workerRequestId as string,
      }),
      continuation: Number(meta().continuation ?? 0),
    }),
  recordProgress: (input: { requestId: string }) => {
    if (meta().status !== 'processing' || meta().workerRequestId !== input.requestId) {
      return Promise.resolve(false);
    }
    state.s.progress += 1;
    return Promise.resolve(true);
  },
  releaseForContinuation: (input: { requestId: string; nextContinuation: number; now: Date }) => {
    if (meta().status !== 'processing' || meta().workerRequestId !== input.requestId) {
      return Promise.resolve(false);
    }
    meta().continuation = input.nextContinuation;
    meta().leaseUntil = input.now.toISOString();
    return Promise.resolve(true);
  },
  putPageResult: (input: { fileId: string; page: number; attributes: Record<string, unknown> }) => {
    const SK = `PAGE#${input.fileId}#${String(input.page).padStart(3, '0')}`;
    state.s.pages.set(SK, { PK: `IMPORT#${IMPORT_ID}`, SK, fileId: input.fileId, page: input.page, ...input.attributes });
    state.s.puts += 1;
    state.s.afterPut?.(state.s.puts);
    return Promise.resolve({ outcome: 'written' as const });
  },
  queryProposals: () => Promise.resolve([...state.s.proposals.values()].map((p) => ({ ...p }))),
  queryPageResults: () => Promise.resolve([...state.s.pages.values()].map((p) => ({ ...p }))),
  replaceProposals: (_id: string, items: readonly PlainItem[]) => {
    state.s.proposals.clear();
    for (const i of items) state.s.proposals.set(String(i.SK), i);
    state.s.afterReplace?.();
    return Promise.resolve({ written: items.length, deleted: 0 });
  },
  batchDeleteByKeys: (_id: string, sks: readonly string[]) => {
    for (const sk of sks) {
      state.s.pages.delete(sk);
      state.s.proposals.delete(sk);
      state.s.deletes.push(sk);
    }
    return Promise.resolve();
  },
  addSpend: (input: { costMicroUsd: number; pagesBilled: number; modelId: string }) => {
    state.s.spend.push({ ...input });
    return Promise.resolve(input.pagesBilled > 0);
  },
  finaliseImport: (input: {
    requestId: string;
    outcome: string;
    reason?: string;
    groups?: unknown;
    pages: number;
  }) => {
    const m = meta();
    if (m.status !== 'processing' || m.workerRequestId !== input.requestId) {
      return Promise.resolve({ outcome: 'not_current' as const });
    }
    m.status = input.outcome;
    if (input.reason !== undefined) m.reason = input.reason;
    if (input.groups !== undefined) m.groups = input.groups;
    delete m.leaseUntil;
    m.version = Number(m.version) + 1;
    if (input.outcome === 'failed') {
      if (m.quotaCommitted !== true && m.quotaReleased !== true) {
        state.s.quota.counted -= 1;
        m.quotaReleased = true;
      }
    } else {
      if (m.quotaCommitted !== true) {
        state.s.quota.committed += 1;
        m.quotaCommitted = true;
      }
      state.s.quota.pages += input.pages;
      m.readyAt = NOW.toISOString();
    }
    state.s.finalised.push({ ...m });
    return Promise.resolve({ outcome: 'finalised' as const });
  },
};
