// Shared setup of the 007 import specs [US-044..US-049]: signed-in session with pets, the 006 vault and storage
// mocks, a fresh imports mock, and the review fixture (one import under review with a stateful backend). Synthetic
// data only; additive, no older spec depends on it.
import type { Page } from '@playwright/test';
import { installDocumentsApi, type DocumentsApi } from './documents-api.ts';
import { addPets, signInWithHealth, type HealthSession } from './health-setup.ts';
import {
  attachReviewBackend,
  field,
  fileIdOf,
  iid,
  importItem,
  installImportsApi,
  pageUrlsDoc,
  proposal,
  reviewDoc,
  type ImportsApi,
  type ReviewBackend,
} from './imports-api.ts';
import type { Lang, MockBackend } from './mock-cognito.ts';
import type { PetDoc } from './pets-api.ts';
import { installStorageGate, type StorageGate } from './storage-gate.ts';

export interface ImportsSession {
  session: HealthSession;
  rex: PetDoc;
  miso: PetDoc;
  imports: ImportsApi;
  docs: DocumentsApi;
  gate: StorageGate;
}

/** Signs in with two pets (Rex, Miso) and installs the 006 and 007 mocks (the later route wins). */
export async function setupImports(
  page: Page,
  backend: MockBackend,
  lang: Lang = 'en',
): Promise<ImportsSession> {
  const session = await signInWithHealth(page, backend, lang);
  const [rex, miso] = addPets(session, 2) as [PetDoc, PetDoc];
  const docs = await installDocumentsApi(page);
  const gate = await installStorageGate(page);
  const imports = await installImportsApi(page);
  return { session, rex, miso, imports, docs, gate };
}

export const IMPORT_N = 1;

export interface ReviewSetup extends ImportsSession {
  review: ReviewBackend['review'];
  bk: ReviewBackend;
}

export interface ReviewSeed {
  /** Replaces the default proposals. */
  proposals?: Record<string, unknown>[];
  pages?: number;
  groups?: Record<string, unknown>[];
  importExtra?: Record<string, unknown>;
}

/** The default three proposals: a rabies vaccination with a low-confidence batch, a deworming and a vaccination. */
export function defaultProposals(): Record<string, unknown>[] {
  return [
    proposal(1, 'rabies_vaccination', {
      date: field(IMPORT_N, '2025-03-01'),
      product: field(IMPORT_N, 'Nobivac Rabies'),
      batch: field(IMPORT_N, 'AB123', { confidence: 'low', requiresAck: true }),
      validUntil: field(IMPORT_N, '2028-03-01', {
        sources: [{ fileId: fileIdOf(IMPORT_N), page: 1, box: [0.2, 0.5, 0.7, 0.58] }],
      }),
      vetName: field(IMPORT_N, 'Dr Martin'),
    }),
    proposal(2, 'antiparasitic', {
      date: field(IMPORT_N, '2025-04-10'),
      product: field(IMPORT_N, 'Milbemax', { confidence: 'medium' }),
      treatmentKind: field(IMPORT_N, 'internal'),
    }),
    proposal(3, 'vaccination', {
      date: field(IMPORT_N, '2025-05-02'),
      product: field(IMPORT_N, 'Eurican DHPPi'),
    }),
  ];
}

/**
 * Seeds one `ready_for_review` import for Rex with a stateful backend (edits, decisions, groups, confirm, discard,
 * reminder decisions) and its page image address (served by the documents bucket mock).
 */
export async function setupReview(
  page: Page,
  backend: MockBackend,
  lang: Lang = 'en',
  seed: ReviewSeed = {},
): Promise<ReviewSetup> {
  const base = await setupImports(page, backend, lang);
  const proposals = seed.proposals ?? defaultProposals();
  const review = reviewDoc(IMPORT_N, proposals, {
    pages: seed.pages ?? 1,
    importExtra: {
      target: { kind: 'pet', petId: base.rex.petId },
      groups: seed.groups ?? [
        {
          groupId: 'g1',
          label: 'Pet 1',
          labelParams: { index: 1 },
          proposalCount: proposals.length,
          assignment: { kind: 'pet', petId: base.rex.petId },
        },
      ],
      ...seed.importExtra,
    },
  });
  // The summary depends on the groups: recompute once they are in place.
  const bk = attachReviewBackend(base.imports, iid(IMPORT_N), review);
  base.imports.pageUrls.set(
    `${bk.importId}/${fileIdOf(IMPORT_N)}`,
    pageUrlsDoc(IMPORT_N, seed.pages ?? 1),
  );
  base.imports.items.set(
    bk.importId,
    importItem(IMPORT_N, { petId: base.rex.petId, petName: 'Rex' }),
  );
  return { ...base, review: bk.review, bk };
}
