// Fixtures and a fake API of the review screen tests (T024): an `ImportReview` with two files, three proposals and a
// tiny server simulation behind the mocked `apiRequest` (patches change the proposal and bump its version).
import type {
  ImportReview,
  ProposalPatch,
  ProposalView,
} from '@truffe-pet-health/shared/api/imports';
import { vi } from 'vitest';

export const id = (c: string, n = 0): string => `01J${c.repeat(21)}${String(n).padStart(2, '0')}`;
export const IMPORT_ID = id('B');
export const FILE1 = id('C', 1);
export const FILE2 = id('C', 2);
export const PET = id('D');
export const PET2 = id('E');
export const CONTACT = id('F', 1);
export const P1 = id('G', 1);
export const P2 = id('G', 2);
export const P3 = id('G', 3);

export const petsPage = {
  items: [
    {
      petId: PET,
      name: 'Rex',
      species: 'dog',
      status: 'active',
      updatedAt: '2026-01-01T00:00:00Z',
    },
    {
      petId: PET2,
      name: 'Mina',
      species: 'cat',
      status: 'active',
      updatedAt: '2026-01-01T00:00:00Z',
    },
  ],
  limits: { activePets: 2, maxActivePets: 20 },
};

const found = (value: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  value,
  status: 'found',
  confidence: 'high',
  sources: [{ fileId: FILE1, page: 1, box: [0.1, 0.2, 0.5, 0.3] }],
  requiresAck: false,
  acknowledged: false,
  edited: false,
  ...extra,
});

export function baseReview(): ImportReview {
  return {
    import: {
      importId: IMPORT_ID,
      status: 'ready_for_review',
      target: { kind: 'pet', petId: PET },
      files: [
        { fileId: FILE1, index: 0, source: 'upload', status: 'done', pages: 2 },
        { fileId: FILE2, index: 1, source: 'upload', status: 'done', pages: 1 },
      ],
      fileCount: 2,
      groups: [
        {
          groupId: 'g1',
          label: 'g1',
          labelParams: { index: 1, chipSuffix: '123' },
          proposalCount: 3,
          assignment: { kind: 'pet', petId: PET },
        },
      ],
      keepOriginals: true,
      createdAt: '2026-12-01T10:00:00Z',
      deletesOn: '2027-01-01',
      version: 3,
    },
    pages: [
      { fileId: FILE1, page: 1, docType: 'vaccination_record', width: 1200, height: 1600 },
      { fileId: FILE1, page: 2, docType: 'vaccination_record', width: 1200, height: 1600 },
      { fileId: FILE2, page: 1, docType: 'prescription', width: 1200, height: 1600 },
    ],
    proposals: [
      {
        proposalId: P1,
        groupId: 'g1',
        recordType: 'rabies_vaccination',
        fields: {
          product: found('Rabisin'),
          batch: found('L123', {
            confidence: 'low',
            requiresAck: true,
            sources: [{ fileId: FILE2, page: 1 }],
          }),
          date: found('2026-03-01'),
        },
        decision: 'undecided',
        version: 1,
      },
      {
        proposalId: P2,
        groupId: 'g1',
        recordType: 'antiparasitic',
        fields: {
          product: {
            status: 'not_found',
            sources: [],
            requiresAck: true,
            acknowledged: false,
            edited: false,
          },
          date: found('2026-04-01', { status: 'found' }),
        },
        decision: 'undecided',
        version: 1,
      },
      {
        proposalId: P3,
        groupId: 'g1',
        recordType: 'clinical_examination',
        fields: { date: found('2026-05-01') },
        decision: 'undecided',
        version: 1,
      },
    ] as unknown as ProposalView[],
    summary: {
      undecided: 3,
      unacknowledgedFlags: 2,
      canAcceptAllRemaining: false,
      canConfirm: false,
    },
  };
}

export const pageUrls = (fileId: string, n: number): Record<string, unknown> => ({
  fileId,
  pages: Array.from({ length: n }, (_, i) => ({
    page: i + 1,
    url: `https://s3.example/${fileId}/p${String(i + 1)}.webp?X-Amz-Expires=300`,
    width: 1200,
    height: 1600,
    expiresAt: '2099-01-01T00:00:00Z',
  })),
});

export interface FakeApi {
  review: ImportReview;
  writes: { method: string; path: string; body: unknown; headers: Record<string, string> }[];
  onProposalPatch?: (proposalId: string, patch: ProposalPatch) => unknown;
  onConfirm?: (body: unknown, post: number) => unknown;
  confirmPosts: number;
  pageCalls: number;
}

/** Applies a proposal patch the way the server does (enough for the screen tests). */
export function applyPatch(proposal: ProposalView, patch: ProposalPatch): ProposalView {
  const fields = { ...proposal.fields };
  for (const name of patch.acknowledge ?? []) {
    const f = fields[name];
    if (f) fields[name] = { ...f, acknowledged: true };
  }
  for (const name of patch.unacknowledge ?? []) {
    const f = fields[name];
    if (f) fields[name] = { ...f, acknowledged: false };
  }
  for (const [name, value] of Object.entries(patch.edits ?? {})) {
    const f = fields[name];
    if (f)
      fields[name] = {
        ...f,
        ...(value === null ? { value: undefined } : { value }),
        status: value === null ? f.status : 'found',
        edited: true,
        acknowledged: true,
      };
  }
  return {
    ...proposal,
    fields,
    decision: patch.decision ?? proposal.decision,
    ...(patch.duplicateAction ? { duplicateAction: patch.duplicateAction } : {}),
    version: proposal.version + 1,
  };
}

export function createFakeApi(review: ImportReview = baseReview()): {
  api: FakeApi;
  mock: (
    path: string,
    options?: { method?: string; body?: unknown; headers?: Record<string, string> },
  ) => Promise<unknown>;
} {
  const api: FakeApi = { review, writes: [], confirmPosts: 0, pageCalls: 0 };
  const mock = vi.fn(
    (
      path: string,
      options?: { method?: string; body?: unknown; headers?: Record<string, string> },
    ): Promise<unknown> => {
      const method = options?.method ?? 'GET';
      if (path.startsWith('/v1/pets')) return Promise.resolve(petsPage);
      if (path.startsWith('/v1/contacts'))
        return Promise.resolve({
          items: [{ contactId: CONTACT, clinicName: 'Clinique du Parc', kind: 'vet' }],
        });
      if (path === `/v1/imports/${IMPORT_ID}/review`) return Promise.resolve(api.review);
      const pages = /^\/v1\/imports\/[^/]+\/files\/([^/]+)\/pages$/.exec(path);
      if (pages?.[1]) {
        api.pageCalls += 1;
        return Promise.resolve(pageUrls(pages[1], pages[1] === FILE1 ? 2 : 1));
      }
      if (method !== 'GET')
        api.writes.push({
          method,
          path,
          body: options?.body,
          headers: options?.headers ?? {},
        });
      const prop = /\/proposals\/([^/]+)$/.exec(path);
      if (prop?.[1] && method === 'PATCH') {
        const patch = options?.body as ProposalPatch;
        const custom = api.onProposalPatch?.(prop[1], patch);
        if (custom instanceof Error) return Promise.reject(custom);
        const index = api.review.proposals.findIndex((p) => p.proposalId === prop[1]);
        const current = api.review.proposals[index];
        if (!current) return Promise.reject(new Error('unknown proposal'));
        const next = applyPatch(current, patch);
        api.review = {
          ...api.review,
          proposals: api.review.proposals.map((p, i) => (i === index ? next : p)),
        };
        return Promise.resolve(next);
      }
      if (path === `/v1/imports/${IMPORT_ID}` && method === 'PATCH') {
        const body = options?.body as { keepOriginals?: boolean };
        api.review = {
          ...api.review,
          import: {
            ...api.review.import,
            ...(body.keepOriginals === undefined ? {} : { keepOriginals: body.keepOriginals }),
            version: api.review.import.version + 1,
          },
        };
        return Promise.resolve(api.review.import);
      }
      if (path === `/v1/imports/${IMPORT_ID}/confirm`) {
        api.confirmPosts += 1;
        const answer = api.onConfirm?.(options?.body, api.confirmPosts);
        if (answer instanceof Error) return Promise.reject(answer);
        return Promise.resolve(answer ?? { status: 'confirmed', createdRecords: 2 });
      }
      if (path === `/v1/imports/${IMPORT_ID}/accept-remaining`) {
        api.review = {
          ...api.review,
          proposals: api.review.proposals.map((p) => ({ ...p, decision: 'accepted' as const })),
          summary: { ...api.review.summary, undecided: 0, canConfirm: true },
        };
        return Promise.resolve(api.review);
      }
      return Promise.resolve(undefined);
    },
  );
  return { api, mock };
}
