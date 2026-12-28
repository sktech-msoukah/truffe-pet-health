// Network mock of the 007 AI import [US-044] [US-047] [US-049] [FR-123] [FR-126] [FR-144]: `/v1/imports*`. The default
// answers are the empty ones (no import, every id unknown), so every older spec keeps working (the dashboard answers
// no pending import, see dashboard-api.ts). A spec that needs data installs its own `installImportsApi(page)` after
// sign-in (the later route wins) and fills `imports`, `reviews`, `pageUrls` and `reminderProposals`, or answers writes
// through `onWrite`. No AI call is ever made: every answer is synthetic and mirrors contracts/openapi.yaml.
import type { Page, Route } from '@playwright/test';
import { installGovernanceApi, type GovernanceApi } from './governance-api.ts';
import { API_ORIGIN } from './mock-cognito.ts';

export interface ImportsWrite {
  method: string;
  path: string;
  query: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

export interface ImportsWriteAnswer {
  status: number;
  /** Omit for 204. */
  body?: unknown;
  headers?: Record<string, string>;
}

export interface ImportsApi {
  /** `ImportListItem` by import id (default: none, so the list is empty). */
  items: Map<string, Record<string, unknown>>;
  /** `ImportView` by import id (`GET /imports/:id`). Default: absent, answered 404. */
  imports: Map<string, unknown>;
  /** `ImportReview` by import id (`GET /imports/:id/review`). Default: absent, answered 404. */
  reviews: Map<string, unknown>;
  /** `PageUrls` by `<importId>/<fileId>`. Default: absent, answered 404. */
  pageUrls: Map<string, unknown>;
  /** `ReminderProposalList` items by import id (default: empty list). */
  reminderProposals: Map<string, unknown[]>;
  /** Replaces the list answer: receives the request URL (limit, cursor). */
  listResponder?: (url: URL) => { items: unknown[]; nextCursor?: string } | undefined;
  /** Answers POST/PATCH/DELETE. Return `undefined` to let the request fall through (404 by default). */
  onWrite?: (write: ImportsWrite) => ImportsWriteAnswer | undefined;
  calls: { method: string; path: string }[];
  writes: ImportsWrite[];
  /** 008 allowance and feedback routes (defaults: 20 of 20 left, feedback 201). */
  governance: GovernanceApi;
}

const IMPORTS_PATH = /^\/v1\/imports(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/;

export async function installImportsApi(page: Page): Promise<ImportsApi> {
  const state: ImportsApi = {
    items: new Map(),
    imports: new Map(),
    reviews: new Map(),
    pageUrls: new Map(),
    reminderProposals: new Map(),
    calls: [],
    writes: [],
    governance: await installGovernanceApi(page),
  };
  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const url = new URL(request.url());
    const method = request.method();
    const match = IMPORTS_PATH.exec(url.pathname);
    if (!match) return route.fallback();
    const [, importId, sub, third] = match;
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id,etag,retry-after',
      vary: 'origin',
    };
    const json = (status: number, payload: unknown): Promise<void> =>
      route.fulfill({
        status,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    const notFound = (): Promise<void> =>
      json(404, { code: 'NOT_FOUND', message: 'errors.notFound' });
    if (method !== 'GET') {
      let body: Record<string, unknown> = {};
      try {
        body = request.postData() ? (JSON.parse(request.postData() ?? '') as typeof body) : {};
      } catch {
        body = {};
      }
      const write: ImportsWrite = {
        method,
        path: url.pathname,
        query: url.search.replace(/^\?/, ''),
        body,
        headers: request.headers(),
      };
      const answer = state.onWrite?.(write);
      if (!answer) return notFound();
      state.writes.push(write);
      const headers = { ...cors, ...answer.headers };
      if (answer.body === undefined) return route.fulfill({ status: answer.status, headers });
      return route.fulfill({
        status: answer.status,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(answer.body),
      });
    }
    state.calls.push({ method, path: url.pathname + url.search });
    if (!importId) {
      const custom = state.listResponder?.(url);
      if (custom) return json(200, custom);
      return json(200, { items: [...state.items.values()] });
    }
    if (!sub)
      return state.imports.has(importId) ? json(200, state.imports.get(importId)) : notFound();
    if (sub === 'review' && !third) {
      return state.reviews.has(importId) ? json(200, state.reviews.get(importId)) : notFound();
    }
    if (sub === 'files' && third) {
      const key = `${importId}/${third}`;
      return state.pageUrls.has(key) ? json(200, state.pageUrls.get(key)) : notFound();
    }
    if (sub === 'reminder-proposals') {
      return json(200, { items: state.reminderProposals.get(importId) ?? [] });
    }
    return notFound();
  };
  await page.route(new RegExp(`^${API_ORIGIN.replace(/[.]/g, '[.]')}/v1/imports(/|\\?|$)`), handle);
  return state;
}

// ---------------------------------------------------------------------------- builders (synthetic data)

const STAMP = '2026-12-20T10:00:00Z';

/** 26-character import id (Crockford alphabet, no I L O U): `01JJJJ...` + two digits. */
export const iid = (n: number): string => `01JJJJJJJJJJJJJJJJJJJJJJ${String(n).padStart(2, '0')}`;

/** A minimal `ImportView` (strict schema): one uploaded file, `ready_for_review`. */
export function importView(
  n: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    importId: iid(n),
    status: 'ready_for_review',
    target: { kind: 'new_pet' },
    files: [
      {
        fileId: `01JFFFFFFFFFFFFFFFFFFFFF${String(n).padStart(2, '0')}`,
        index: 0,
        source: 'upload',
        mime: 'application/pdf',
        pages: 1,
        status: 'done',
      },
    ],
    fileCount: 1,
    pageCount: 1,
    keepOriginals: false,
    createdAt: STAMP,
    version: 1,
    ...extra,
  };
}

/** An `ImportListItem` matching `importView(n)`. */
export function importItem(
  n: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    importId: iid(n),
    status: 'ready_for_review',
    fileCount: 1,
    pageCount: 1,
    createdAt: STAMP,
    notSaved: true,
    ...extra,
  };
}

// ---------------------------------------------------------------------------- review builders and stateful backend

/** 26-character proposal id: `01JPPP...` + two digits. */
export const pid = (n: number): string => `01J${'P'.repeat(21)}${String(n).padStart(2, '0')}`;
/** 26-character file id of `importView(n)` (page images). */
export const fileIdOf = (n: number): string =>
  `01JFFFFFFFFFFFFFFFFFFFFF${String(n).padStart(2, '0')}`;
/** 26-character reminder proposal id. */
export const rpid = (n: number): string => `01J${'R'.repeat(21)}${String(n).padStart(2, '0')}`;
/** 26-character record id. */
export const recid = (n: number): string => `01JCCCCCCCCCCCCCCCCCCCCC${String(n).padStart(2, '0')}`;

const BUCKET = 'https://truffe-pet-health-dev-documents-000000000000.s3.eu-west-1.amazonaws.com';

export interface FieldOptions {
  status?: 'found' | 'not_found' | 'not_readable';
  confidence?: 'high' | 'medium' | 'low';
  requiresAck?: boolean;
  acknowledged?: boolean;
  edited?: boolean;
  /** Source location on the page of `importView(n)` (default: file 1 page 1 with a box). */
  sources?: { fileId: string; page: number; box?: [number, number, number, number] }[];
}

/** One `ProposalField` (strict schema). */
export function field(
  n: number,
  value: string | undefined,
  options: FieldOptions = {},
): Record<string, unknown> {
  return {
    ...(value !== undefined ? { value } : {}),
    status: options.status ?? 'found',
    confidence: options.confidence ?? 'high',
    sources: options.sources ?? [{ fileId: fileIdOf(n), page: 1, box: [0.1, 0.2, 0.6, 0.3] }],
    requiresAck: options.requiresAck ?? false,
    acknowledged: options.acknowledged ?? false,
    edited: options.edited ?? false,
  };
}

/** A `ProposalView` (strict schema), undecided, in group `g1` by default. */
export function proposal(
  n: number,
  recordType: string,
  fields: Record<string, Record<string, unknown>>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    proposalId: pid(n),
    groupId: 'g1',
    recordType,
    fields,
    decision: 'undecided',
    version: 1,
    ...extra,
  };
}

export interface ReviewOptions {
  importExtra?: Record<string, unknown>;
  pages?: number;
}

/** An `ImportReview` for `importView(n)`: one source file with `pages` page(s) (summary computed from the proposals). */
export function reviewDoc(
  n: number,
  proposals: Record<string, unknown>[],
  options: ReviewOptions = {},
): Record<string, unknown> {
  const pages = options.pages ?? 1;
  const view = importView(n, {
    pageCount: pages,
    deletesOn: '2027-01-19',
    ...options.importExtra,
  });
  (view.files as Record<string, unknown>[])[0] = {
    ...(view.files as Record<string, unknown>[])[0],
    pages,
  };
  const review: Record<string, unknown> = {
    import: view,
    pages: Array.from({ length: pages }, (_v, i) => ({
      fileId: fileIdOf(n),
      page: i + 1,
      docType: 'vaccination_record',
      width: 800,
      height: 1100,
      outcome: 'done',
    })),
    proposals,
    summary: {
      undecided: 0,
      unacknowledgedFlags: 0,
      canAcceptAllRemaining: false,
      canConfirm: false,
    },
  };
  refreshSummary(review as unknown as ReviewDocShape);
  return review;
}

export interface FieldDoc {
  value?: string | undefined;
  status: string;
  confidence?: string | undefined;
  sources: unknown[];
  requiresAck: boolean;
  acknowledged: boolean;
  edited: boolean;
}

export interface ProposalDoc {
  proposalId: string;
  groupId: string;
  recordType: string;
  fields: Record<string, FieldDoc>;
  decision: string;
  version: number;
  validationIssues?: unknown[] | undefined;
  duplicateAction?: unknown;
  vetMatch?: Record<string, unknown> | undefined;
  canAccept?: boolean | undefined;
}

export interface GroupDoc {
  groupId: string;
  proposalCount: number;
  assignment?: Record<string, unknown> | undefined;
  mismatch?:
    | {
        resolution?: string | undefined;
        otherPetId?: string | undefined;
        targetNumberSuffix?: string | undefined;
        documentNumberSuffix?: string | undefined;
      }
    | undefined;
}

/** Typed view of the `ImportReview` document the mock serves (the fields the mock reads or writes). */
export interface ReviewDocShape {
  import: {
    importId: string;
    version: number;
    status: string;
    keepOriginals: boolean;
    groups?: GroupDoc[] | undefined;
  };
  proposals: ProposalDoc[];
  summary: Record<string, unknown>;
}

interface ProposalPatchBody {
  acknowledge?: string[];
  unacknowledge?: string[];
  edits?: Record<string, string | null>;
  duplicateAction?: unknown;
  vetContact?: Record<string, unknown>;
  decision?: string;
}

interface ImportPatchBody {
  groups?: { groupId: string; assignment?: Record<string, unknown>; resolution?: string }[];
  keepOriginals?: boolean;
}

interface ReminderDoc {
  reminderProposalId: string;
  decision: string;
  [key: string]: unknown;
}

interface ReminderDecisionBody {
  decision: string;
  edits?: Record<string, unknown>;
}

const flaggedFields = (p: ProposalDoc): string[] =>
  Object.entries(p.fields)
    .filter(([, f]) => f.requiresAck && !f.acknowledged)
    .map(([name]) => name);

/** Recomputes `summary` and `canAccept` the way the server does (decisions, flags, groups, mismatches). */
export function refreshSummary(review: ReviewDocShape): void {
  const proposals = review.proposals;
  const undecided = proposals.filter((p) => p.decision === 'undecided');
  const flags = undecided.reduce((sum, p) => sum + flaggedFields(p).length, 0);
  for (const p of proposals) {
    p.canAccept = flaggedFields(p).length === 0 && (p.validationIssues ?? []).length === 0;
  }
  const groups = review.import.groups ?? [];
  const groupsOk = groups.every((g) => g.assignment !== undefined || g.proposalCount === 0);
  const mismatchOk = groups.every(
    (g) => g.mismatch === undefined || g.mismatch.resolution !== undefined,
  );
  review.summary = {
    undecided: undecided.length,
    unacknowledgedFlags: flags,
    canAcceptAllRemaining:
      undecided.length > 0 && flags === 0 && undecided.every((p) => p.canAccept === true),
    canConfirm:
      undecided.length === 0 &&
      groupsOk &&
      mismatchOk &&
      proposals.some((p) => p.decision === 'accepted'),
  };
}

const versionOf = (headers: Record<string, string>): number =>
  Number(String(headers['if-match'] ?? '').replace(/[^0-9]/g, ''));

export interface ReviewBackend {
  importId: string;
  /** The live `ImportReview` (also what `GET .../review` answers). Mutate it, then call `refreshSummary`. */
  review: ReviewDocShape;
  proposalPatches: { proposalId: string; ifMatch: number; body: Record<string, unknown> }[];
  importPatches: Record<string, unknown>[];
  acceptRemainingCalls: number;
  confirms: { body: Record<string, unknown>; key: string | undefined }[];
  /** Answers of the next confirm posts, in order (default after the queue: 200 confirmed). */
  confirmAnswers: ImportsWriteAnswer[];
  /** The next proposal PATCH answers 409 VERSION_CONFLICT carrying the current proposal (another device edited it). */
  conflictNext: boolean;
  discards: number;
  retries: number;
  reminderDecisions: { reminderProposalId: string; body: Record<string, unknown> }[];
}

/**
 * Stateful write handler for one import under review: proposal edits, decisions, groups, accept-remaining,
 * confirm, discard, retry and reminder decisions all change the mock the way the server would. The spec adds the
 * review (and page urls) to the `ImportsApi` before navigating.
 */
export function attachReviewBackend(
  api: ImportsApi,
  importId: string,
  document: Record<string, unknown>,
): ReviewBackend {
  const review = document as unknown as ReviewDocShape;
  const backend: ReviewBackend = {
    importId,
    review,
    proposalPatches: [],
    importPatches: [],
    acceptRemainingCalls: 0,
    confirms: [],
    confirmAnswers: [],
    conflictNext: false,
    discards: 0,
    retries: 0,
    reminderDecisions: [],
  };
  api.reviews.set(importId, review);
  api.imports.set(importId, review.import);
  api.onWrite = (write) => {
    const base = `/v1/imports/${importId}`;
    const bump = (): void => {
      review.import.version += 1;
      api.imports.set(importId, review.import);
    };
    const proposalMatch = new RegExp(`^${base}/proposals/([^/]+)$`).exec(write.path);
    if (write.method === 'PATCH' && proposalMatch) {
      const target = review.proposals.find((p) => p.proposalId === proposalMatch[1]);
      if (!target) return { status: 404, body: { code: 'NOT_FOUND', message: 'errors.notFound' } };
      const body = write.body as ProposalPatchBody;
      backend.proposalPatches.push({
        proposalId: target.proposalId,
        ifMatch: versionOf(write.headers),
        body: write.body,
      });
      if (backend.conflictNext || versionOf(write.headers) !== target.version) {
        backend.conflictNext = false;
        return {
          status: 409,
          body: {
            code: 'VERSION_CONFLICT',
            message: 'errors.versionConflict',
            details: { current: target },
          },
        };
      }
      for (const name of body.acknowledge ?? []) {
        const f = target.fields[name];
        if (f) f.acknowledged = true;
      }
      for (const name of body.unacknowledge ?? []) {
        const f = target.fields[name];
        if (f) f.acknowledged = false;
      }
      for (const [name, value] of Object.entries(body.edits ?? {})) {
        const current: FieldDoc =
          target.fields[name] ?? (field(0, undefined, { sources: [] }) as unknown as FieldDoc);
        target.fields[name] =
          value === null
            ? { ...current, value: undefined, status: 'not_found', edited: true }
            : {
                ...current,
                value,
                status: 'found',
                edited: true,
                acknowledged: current.requiresAck ? true : current.acknowledged,
              };
        delete target.validationIssues;
      }
      if (body.duplicateAction) target.duplicateAction = body.duplicateAction;
      if (body.vetContact) target.vetMatch = { ...target.vetMatch, ...body.vetContact };
      if (body.decision) {
        const flagged = flaggedFields(target);
        if (
          body.decision === 'accepted' &&
          (flagged.length > 0 || (target.validationIssues ?? []).length > 0)
        ) {
          return {
            status: 409,
            body: {
              code: 'ACKNOWLEDGEMENT_REQUIRED',
              message: 'errors.acknowledgementRequired',
              details: { fields: flagged },
            },
          };
        }
        target.decision = body.decision;
      }
      target.version += 1;
      refreshSummary(review);
      return { status: 200, body: target };
    }
    if (write.method === 'PATCH' && write.path === base) {
      const body = write.body as ImportPatchBody;
      backend.importPatches.push(write.body);
      for (const change of body.groups ?? []) {
        const group = (review.import.groups ?? []).find((g) => g.groupId === change.groupId);
        if (!group) continue;
        if (change.assignment) group.assignment = change.assignment;
        if (change.resolution && group.mismatch) {
          group.mismatch.resolution = change.resolution;
          if (change.resolution === 'new_pet') group.assignment = { kind: 'new_pet' };
          if (change.resolution === 'assign_other' && group.mismatch.otherPetId) {
            group.assignment = { kind: 'pet', petId: group.mismatch.otherPetId };
          }
        }
      }
      if (typeof body.keepOriginals === 'boolean') review.import.keepOriginals = body.keepOriginals;
      bump();
      refreshSummary(review);
      return { status: 200, body: review.import };
    }
    if (write.method === 'POST' && write.path === `${base}/accept-remaining`) {
      backend.acceptRemainingCalls += 1;
      for (const p of review.proposals) if (p.decision === 'undecided') p.decision = 'accepted';
      bump();
      refreshSummary(review);
      return { status: 200, body: review };
    }
    if (write.method === 'POST' && write.path === `${base}/confirm`) {
      backend.confirms.push({ body: write.body, key: write.headers['idempotency-key'] });
      const queued = backend.confirmAnswers.shift();
      if (queued) return queued;
      review.import.status = 'confirmed';
      api.imports.set(importId, review.import);
      const accepted = review.proposals.filter((p) => p.decision === 'accepted').length;
      return {
        status: 200,
        body: { status: 'confirmed', createdRecords: accepted, originals: 'none' },
      };
    }
    if (write.method === 'POST' && write.path === `${base}/retry`) {
      backend.retries += 1;
      review.import.status = 'queued';
      bump();
      return { status: 200, body: review.import };
    }
    if (write.method === 'DELETE' && write.path === base) {
      backend.discards += 1;
      api.items.delete(importId);
      api.imports.delete(importId);
      api.reviews.delete(importId);
      return { status: 204 };
    }
    const reminderMatch = new RegExp(`^${base}/reminder-proposals/([^/]+)$`).exec(write.path);
    if (write.method === 'POST' && reminderMatch) {
      const list = (api.reminderProposals.get(importId) ?? []) as ReminderDoc[];
      const target = list.find((p) => p.reminderProposalId === reminderMatch[1]);
      if (!target) return { status: 404, body: { code: 'NOT_FOUND', message: 'errors.notFound' } };
      const body = write.body as unknown as ReminderDecisionBody;
      backend.reminderDecisions.push({
        reminderProposalId: target.reminderProposalId,
        body: write.body,
      });
      target.decision = body.decision;
      if (body.edits) Object.assign(target, body.edits);
      return { status: 200, body: target };
    }
    return undefined;
  };
  return backend;
}

/** `PageUrls` of `importView(n)`'s file, served by the documents bucket mock (`installStorageGate`). */
export function pageUrlsDoc(n: number, pages = 1): Record<string, unknown> {
  return {
    fileId: fileIdOf(n),
    pages: Array.from({ length: pages }, (_v, i) => ({
      page: i + 1,
      url: `${BUCKET}/import-${String(n)}-page-${String(i + 1)}.png?sig=a`,
      width: 800,
      height: 1100,
      expiresAt: '2099-01-01T00:00:00Z',
    })),
  };
}

/** A `ReminderProposalView` (strict schema). */
export function reminderProposal(
  n: number,
  petId: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    reminderProposalId: rpid(n),
    kind: 'booster',
    action: 'create',
    petId,
    recordId: recid(1),
    title: 'Rabies booster',
    dueDate: '2027-03-01',
    leadDays: [60, 30, 7],
    decision: 'undecided',
    ...extra,
  };
}
