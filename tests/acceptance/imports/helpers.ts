/**
 * Helpers of the 007 acceptance suites (AI import and review) [T036].
 * Reuses the 006/005/004/003/002/001 harness (tests/acceptance/documents/helpers.ts and what it re-exports):
 *  - the ONE main user of the run (state file in `.tmp/`), pets found or created BY FIXED NAME and never deleted
 *    ("Rex", "Max", plus "Luna" created by the import flow only when absent), second user for the DISC-2 and
 *    cross-account steps (1 more sign-up, deleted at the end of its suite);
 *  - every suite first reads the dev parameter `/truffe-pet-health/dev/imports/extractor-mode`: the suites run against
 *    the FAKE extractor only, so they skip with a message when a Bedrock window is open. Nothing here opens the
 *    window, sets or needs RUN_BEDROCK, or imports the Bedrock SDK (R-23, tests/guards/no-bedrock-in-tests.test.ts);
 *  - uploads through the presigned POSTs, bounded polls (<= 5 min per import), paced creates (route throttle rate 2,
 *    burst 5; 20 creates per hour per account), a tracker that discards the imports and deletes the records,
 *    reminders and vault documents a suite created, and timings written to `.tmp/acceptance-007-timings.jsonl`.
 * The malware test file only exists through `eicarBytes()` (tests/acceptance/pets/helpers.ts).
 * Fixtures: tests/fixtures/imports/* (fictitious data only). The fake extractor maps each file by its SHA-256, so the
 * extractions are fixed: a rabies vaccination of 2024-05-10 batch "DEMO-RB-0001" valid until 2027-05-09, passports
 * with chips 250269800000678 ("Mimosa") and 250269800000901 ("Bruno"), and so on (services/api/src/imports/ai/fixtures).
 * Never run in CI and never against prod.
 */
import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type {
  ImportCreateResponse,
  ImportListItem,
  ImportReview,
  ImportView,
  ProposalView,
  ReminderProposalView,
  ConfirmResult,
} from '@truffe-pet-health/shared/api/imports';
import type { TestContext } from 'vitest';

import {
  api,
  cleanupUser,
  docTracker,
  getRecord,
  getPet,
  ifMatch,
  postToS3,
  pollUntil,
  remKey,
  sleep,
  startMain,
  srpSignIn,
  expectTokens,
  startSecond,
  todayOf,
  token,
  tracker,
  ZONE,
  type ApiResult,
  type DocTracker,
  type IdentityRuntime,
  type PetsSuite,
  type Tracker,
} from '../documents/helpers.ts';

export * from '../documents/helpers.ts';
export type {
  ConfirmResult,
  ImportCreateResponse,
  ImportListItem,
  ImportReview,
  ImportView,
  ProposalView,
  ReminderProposalView,
};

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------------------

/** Dev parameter of the extractor mode (infra/config/dev.ts). `fake`, absent, or an expired window all mean fake. */
export const EXTRACTOR_MODE_PARAMETER = '/truffe-pet-health/dev/imports/extractor-mode';
/** One import: queued -> ready (SC-007-002, 5 min bound of the task). */
export const IMPORT_POLL_TIMEOUT_MS = 300_000;
/** Create pacing: route throttle rate 2 / burst 5, 20 creates per hour per account. */
export const IMPORT_CREATE_PACE_MS = 3_000;
export const REVIEW_PACE_MS = 400;
export const MAX_WINDOW_MS = 2 * 3_600_000;

/** Fictitious chips of the fixtures and of the acceptance pets. */
export const CHIP_MIMOSA = '250269800000678';
export const CHIP_BRUNO = '250269800000901';
export const CHIP_LUNA = '250269800000001';
/** A chip that matches no fixture (used to give Rex a stored chip that differs from every passport). */
export const CHIP_OTHER = '250269800000555';

export const TERMINAL: readonly string[] = [
  'ready_for_review',
  'partially_completed',
  'failed',
  'confirmed',
];

// ---------------------------------------------------------------------------------------------------------
// Wire types the suites read beyond the shared schemas
// ---------------------------------------------------------------------------------------------------------

export interface ImportErr {
  code?: string;
  message?: string;
  details?: {
    reason?: string;
    limit?: string;
    max?: number;
    docType?: string;
    seq?: number;
    fields?: string[];
    proposals?: string[];
    undecided?: number;
    unassignedGroups?: string[];
    unresolvedMismatches?: string[];
    issues?: { path: string | (string | number)[]; code: string }[];
    current?: unknown;
  };
}

export type Res<T> = ApiResult<T & ImportErr>;

export interface FixtureFile {
  readonly name: string;
  readonly bytes: Buffer;
  readonly mime: string;
}

const FIXTURE_DIR = fileURLToPath(new URL('../../fixtures/imports/', import.meta.url));

/** A committed fixture of tests/fixtures/imports (PNG or PDF). */
export function fixture(name: string): FixtureFile {
  return {
    name,
    bytes: readFileSync(`${FIXTURE_DIR}${name}`),
    mime: name.endsWith('.pdf') ? 'application/pdf' : 'image/png',
  };
}

export const OWNER_STRINGS_PATH = '../../fixtures/imports/owner-strings.ts';

// ---------------------------------------------------------------------------------------------------------
// Extractor mode guard (each suite, first)
// ---------------------------------------------------------------------------------------------------------

export interface ModeState {
  readonly ok: boolean;
  /** Message of the skip when `ok` is false. */
  readonly message: string;
  readonly raw: string;
}

/** Mirror of `parseExtractorMode` (services/api/src/imports/ai/mode.ts): true when the value means the fake extractor. */
export function isFakeValue(raw: string | undefined, nowMs: number): boolean {
  const prefix = 'bedrock-until:';
  if (!raw?.startsWith(prefix)) return true;
  const iso = raw.slice(prefix.length).trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(iso)) return true;
  const until = Date.parse(iso);
  if (!Number.isFinite(until)) return true;
  return !(until > nowMs && until - nowMs <= MAX_WINDOW_MS);
}

/** Reads the dev parameter through the AWS CLI (no extra SDK). A missing parameter means `fake`. */
export async function readExtractorMode(rt: IdentityRuntime): Promise<ModeState> {
  let raw = '';
  try {
    const { stdout } = await execFileAsync(
      'aws',
      [
        'ssm',
        'get-parameter',
        '--name',
        EXTRACTOR_MODE_PARAMETER,
        '--query',
        'Parameter.Value',
        '--output',
        'text',
        '--region',
        rt.region,
      ],
      { shell: process.platform === 'win32', maxBuffer: 1_000_000 },
    );
    raw = stdout.trim();
  } catch (e) {
    const text = `${(e as Error).message} ${(e as { stderr?: string }).stderr ?? ''}`;
    if (!text.includes('ParameterNotFound')) throw e;
  }
  const fake = isFakeValue(raw === '' ? undefined : raw, Date.now());
  return {
    ok: fake,
    raw,
    message: fake
      ? ''
      : `Skipped: ${EXTRACTOR_MODE_PARAMETER} holds an open Bedrock window ("${raw}"). The 007 dev acceptance runs on the fake extractor only; run it again once the window is closed (the real-model step is bedrock.acceptance.test.ts, owner-gated).`,
  };
}

/** Wraps a test body: skips with the guard message when the Bedrock window is open. */
export const whenFake =
  (mode: () => ModeState | undefined, body: () => void | Promise<void>) =>
  async (ctx: TestContext): Promise<void> => {
    const m = mode();
    if (m === undefined) throw new Error('The extractor-mode check did not run (beforeAll).');
    if (!m.ok) ctx.skip(m.message);
    await body();
  };

// ---------------------------------------------------------------------------------------------------------
// Suite context
// ---------------------------------------------------------------------------------------------------------

export interface ImportsSuite {
  readonly s: PetsSuite;
  readonly mode: ModeState;
  readonly records: Tracker;
  readonly docs: DocTracker;
  readonly imports: ImportTracker;
}

/**
 * Main user (DISC-2 acknowledged), extractor-mode check, trackers. Creates the main user only when the state file of
 * the run holds none (0 sign-ups when another suite ran first).
 */
export async function startImports(tag: string): Promise<ImportsSuite> {
  const s = await startMain(tag);
  const mode = await readExtractorMode(s.rt);
  if (!mode.ok) console.warn(`[T036] ${mode.message}`);
  if (mode.ok) await ensureDisc2(s);
  return { s, mode, records: tracker(s), docs: docTracker(s), imports: importTracker(s) };
}

/** Second, throw-away user (1 sign-up): DISC-2 NOT acknowledged. Deleted by `cleanupSecond`-like `endSecond`. */
export async function startFreshUser(tag: string): Promise<PetsSuite> {
  return startSecond(tag);
}

export async function endFreshUser(s: PetsSuite | undefined): Promise<void> {
  if (s === undefined) return;
  await cleanupUser(s.rt, { ...s.user.user }).catch((e: unknown) =>
    console.error(`[T036] second user cleanup failed: ${(e as Error).message}`),
  );
}

export const sub = (s: PetsSuite): string => s.user.user.sub ?? '';

/** Acknowledges DISC-2 (idempotent): the seq comes from the refusal when the notice is still pending. */
export async function ensureDisc2(s: PetsSuite): Promise<void> {
  const profile = await readDisc2(s);
  if (profile !== undefined) return;
  const res = await acknowledgeDisc2(s, 1);
  if (res.status !== 200) throw new Error(`DISC-2 acknowledgement answered ${res.status}`);
}

export const acknowledgeDisc2 = (s: PetsSuite, seq: number): Promise<ApiResult<ImportErr>> =>
  api(s.rt, 'POST', '/v1/me/acceptances', {
    token: token(s),
    body: { items: [{ docType: 'disc2', seq }] },
  });

/** `PROFILE.consents.disc2` read strongly consistent from the table (undefined when not acknowledged). */
export async function readDisc2(
  s: PetsSuite,
): Promise<{ seq?: number; acceptedAt?: string } | undefined> {
  const out = await s.rt.ddb.send(
    new GetCommand({
      TableName: s.rt.tableName,
      Key: { PK: `USER#${sub(s)}`, SK: 'PROFILE' },
      ConsistentRead: true,
    }),
  );
  const consents = out.Item?.consents as
    { disc2?: { seq?: number; acceptedAt?: string } } | undefined;
  const d = consents?.disc2 as { seq?: number; at?: string; acceptedAt?: string } | undefined;
  const acceptedAt = d?.acceptedAt ?? d?.at;
  return d === undefined
    ? undefined
    : {
        ...(d.seq === undefined ? {} : { seq: d.seq }),
        ...(acceptedAt === undefined ? {} : { acceptedAt }),
      };
}

// ---------------------------------------------------------------------------------------------------------
// Timings (SC-007-002, SC-007-003)
// ---------------------------------------------------------------------------------------------------------

/** `<repo>/.tmp/acceptance-007-timings.jsonl`: one JSON line per timed step (`.tmp/` is git-ignored). */
export const TIMINGS_FILE_007 = fileURLToPath(
  new URL('../../../.tmp/acceptance-007-timings.jsonl', import.meta.url),
);

export function recordTiming007(
  kind: string,
  ms: number,
  extra: Record<string, unknown> = {},
): void {
  try {
    mkdirSync(dirname(TIMINGS_FILE_007), { recursive: true });
    appendFileSync(
      TIMINGS_FILE_007,
      `${JSON.stringify({ kind, ms: Math.round(ms), ...extra, at: new Date().toISOString() })}\n`,
      'utf8',
    );
  } catch {
    // timings are evidence, never a reason to fail a test
  }
}

// ---------------------------------------------------------------------------------------------------------
// Imports API
// ---------------------------------------------------------------------------------------------------------

export const importPath = (importId: string, suffix = ''): string =>
  `/v1/imports/${importId}${suffix}`;

let lastCreateAt = 0;

export interface CreateInput {
  readonly target: { kind: 'pet'; petId: string } | { kind: 'new_pet' };
  readonly files?: { mime: string; sizeBytes: number; estimatedPages?: number; label?: string }[];
  readonly vaultDocIds?: string[];
}

/** POST /v1/imports, paced; one wait and retry on `RATE_LIMITED` (Retry-After <= 120 s). */
export async function createImport(
  s: PetsSuite,
  body: CreateInput,
  key = remKey(s, 'imp'),
): Promise<Res<ImportCreateResponse>> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const wait = lastCreateAt + IMPORT_CREATE_PACE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastCreateAt = Date.now();
    const res = await api<ImportCreateResponse & ImportErr>(s.rt, 'POST', '/v1/imports', {
      token: token(s),
      body,
      headers: { 'idempotency-key': key },
    });
    if (res.status !== 429) return res;
    const retryAfter = Number(res.headers.get('retry-after') ?? '0');
    if (!(retryAfter > 0 && retryAfter <= 120) || attempt === 1) return res;
    await sleep(retryAfter * 1000);
  }
  throw new Error('unreachable');
}

export const getImport = (s: PetsSuite, importId: string): Promise<Res<ImportView>> =>
  api(s.rt, 'GET', importPath(importId), { token: token(s) });

export const listImports = (
  s: PetsSuite,
  query = 'limit=50',
): Promise<Res<{ items: ImportListItem[]; nextCursor?: string }>> =>
  api(s.rt, 'GET', `/v1/imports?${query}`, { token: token(s) });

export const getReview = (s: PetsSuite, importId: string): Promise<Res<ImportReview>> =>
  api(s.rt, 'GET', importPath(importId, '/review'), { token: token(s) });

export async function mustReview(s: PetsSuite, importId: string): Promise<ImportReview> {
  const res = await getReview(s, importId);
  if (res.status !== 200)
    throw new Error(`Review answered ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

export const submitImport = (
  s: PetsSuite,
  importId: string,
  key = remKey(s, 'sub'),
): Promise<Res<ImportView>> =>
  api(s.rt, 'POST', importPath(importId, '/submit'), {
    token: token(s),
    headers: { 'idempotency-key': key },
  });

export const retryImport = (
  s: PetsSuite,
  importId: string,
  key = remKey(s, 'rty'),
): Promise<Res<ImportView>> =>
  api(s.rt, 'POST', importPath(importId, '/retry'), {
    token: token(s),
    headers: { 'idempotency-key': key },
  });

export const patchImport = (
  s: PetsSuite,
  importId: string,
  version: number,
  body: Record<string, unknown>,
): Promise<Res<ImportView>> =>
  api(s.rt, 'PATCH', importPath(importId), { token: token(s), body, headers: ifMatch(version) });

/** Assigns every group of an import to a new pet (PATCH groups[].assignment, If-Match = current version). */
export async function assignGroupsToNewPet(s: PetsSuite, importId: string): Promise<void> {
  const view = await getImport(s, importId);
  const groups = (view.body.groups ?? []).map((g) => ({
    groupId: g.groupId,
    assignment: { kind: 'new_pet' },
  }));
  if (groups.length === 0) throw new Error('The import has no group to assign.');
  const res = await patchImport(s, importId, view.body.version, { groups });
  if (res.status !== 200) throw new Error(`Assign to new pet answered ${res.status}`);
}

export const discardImport = (
  s: PetsSuite,
  importId: string,
  version: number,
): Promise<Res<Record<string, never>>> =>
  api(s.rt, 'DELETE', importPath(importId), { token: token(s), headers: ifMatch(version) });

export const patchProposal = async (
  s: PetsSuite,
  importId: string,
  proposal: Pick<ProposalView, 'proposalId' | 'version'>,
  body: Record<string, unknown>,
): Promise<Res<ProposalView>> => {
  await sleep(REVIEW_PACE_MS);
  return api(s.rt, 'PATCH', importPath(importId, `/proposals/${proposal.proposalId}`), {
    token: token(s),
    body,
    headers: ifMatch(proposal.version),
  });
};

export const acceptRemaining = (
  s: PetsSuite,
  importId: string,
  version: number,
): Promise<Res<ImportReview>> =>
  api(s.rt, 'POST', importPath(importId, '/accept-remaining'), {
    token: token(s),
    headers: ifMatch(version),
  });

export const postConfirm = (
  s: PetsSuite,
  importId: string,
  body: { disc3: boolean; keepOriginals?: boolean },
  key = remKey(s, 'cfm'),
): Promise<Res<ConfirmResult>> =>
  api(s.rt, 'POST', importPath(importId, '/confirm'), {
    token: token(s),
    body,
    headers: { 'idempotency-key': key },
  });

/** Posts the confirmation again (any key) while it answers 202, at most 20 posts. Returns the last answer. */
export async function confirmUntilDone(
  s: PetsSuite,
  importId: string,
  body: { disc3: boolean; keepOriginals?: boolean },
): Promise<Res<ConfirmResult>> {
  let last = await postConfirm(s, importId, body);
  for (let i = 0; i < 19 && last.status === 202; i += 1) {
    await sleep(1_000);
    last = await postConfirm(s, importId, body);
  }
  return last;
}

export const listReminderProposals = (
  s: PetsSuite,
  importId: string,
): Promise<Res<{ items: ReminderProposalView[] }>> =>
  api(s.rt, 'GET', importPath(importId, '/reminder-proposals'), { token: token(s) });

export const decideReminderProposal = (
  s: PetsSuite,
  importId: string,
  reminderProposalId: string,
  body: Record<string, unknown>,
): Promise<Res<ReminderProposalView>> =>
  api(s.rt, 'POST', importPath(importId, `/reminder-proposals/${reminderProposalId}`), {
    token: token(s),
    body,
  });

// ---------------------------------------------------------------------------------------------------------
// Upload, submit, poll
// ---------------------------------------------------------------------------------------------------------

export interface StartInput {
  readonly target: CreateInput['target'];
  readonly files?: readonly FixtureFile[];
  readonly vaultDocIds?: string[];
  /** Declared page estimates by file index (omitted: unknown, the server counts). */
  readonly estimatedPages?: readonly (number | undefined)[];
}

export interface Started {
  readonly importId: string;
  readonly fileIds: string[];
  readonly created: ImportCreateResponse;
  readonly postStatuses: number[];
  /** From the first byte posted to the submit answer. */
  readonly submitted: ImportView;
  readonly submittedAtMs: number;
}

/** Create (201), POST every file to its presigned form (< 300), submit (200). Tracks the import for cleanup. */
export async function startImport(
  suite: ImportsSuite,
  input: StartInput,
  options: { submit?: boolean } = {},
): Promise<Started> {
  const { s } = suite;
  const files = input.files ?? [];
  const body: CreateInput = {
    target: input.target,
    ...(files.length > 0 && {
      files: files.map((f, i) => ({
        mime: f.mime,
        sizeBytes: f.bytes.length,
        label: f.name.slice(0, 120),
        ...(typeof input.estimatedPages?.[i] === 'number' && {
          estimatedPages: input.estimatedPages[i],
        }),
      })),
    }),
    ...(input.vaultDocIds !== undefined && { vaultDocIds: input.vaultDocIds }),
  };
  const created = await createImport(s, body);
  if (created.status !== 201)
    throw new Error(`Import create answered ${created.status}: ${JSON.stringify(created.body)}`);
  const importId = created.body.import.importId;
  suite.imports.track(importId);
  const postStatuses: number[] = [];
  for (const form of created.body.uploads) {
    const f = files[form.index];
    if (f === undefined) throw new Error(`Upload form ${form.index} has no file`);
    const status = await postToS3(form.upload, f.bytes, f.mime);
    postStatuses.push(status);
    if (status >= 300) throw new Error(`S3 POST of file ${form.index} answered ${status}`);
  }
  const startedAt = Date.now();
  if (options.submit === false) {
    return {
      importId,
      fileIds: created.body.uploads.map((u) => u.fileId),
      created: created.body,
      postStatuses,
      submitted: created.body.import,
      submittedAtMs: startedAt,
    };
  }
  const submitted = await submitImport(s, importId);
  if (submitted.status !== 200)
    throw new Error(`Submit answered ${submitted.status}: ${JSON.stringify(submitted.body)}`);
  return {
    importId,
    fileIds: created.body.uploads.map((u) => u.fileId),
    created: created.body,
    postStatuses,
    submitted: submitted.body,
    submittedAtMs: startedAt,
  };
}

/** Polls the import (3 s, then 10 s after one minute) for at most 5 minutes until `done(view)`. */
export async function pollImport(
  s: PetsSuite,
  importId: string,
  done: (v: ImportView) => boolean,
  what: string,
  timeoutMs = IMPORT_POLL_TIMEOUT_MS,
): Promise<ImportView> {
  const started = Date.now();
  return pollUntil(
    `${what} (import ${importId})`,
    async () => {
      const res = await getImport(s, importId);
      if (res.status !== 200) throw new Error(`Import status answered ${res.status}`);
      return done(res.body) ? res.body : undefined;
    },
    timeoutMs,
    Date.now() - started < 60_000 ? 3_000 : 10_000,
  );
}

export const isTerminal = (v: ImportView): boolean => TERMINAL.includes(v.status);

export interface Processed extends Started {
  readonly view: ImportView;
  /** Submit to terminal status, in ms (SC-007-002 / SC-007-003). */
  readonly ms: number;
}

/** Start, then wait for a terminal status; writes the timing. */
export async function runImport(
  suite: ImportsSuite,
  input: StartInput,
  label: string,
): Promise<Processed> {
  const started = await startImport(suite, input);
  const view = await pollImport(
    suite.s,
    started.importId,
    isTerminal,
    `${label} reaches a terminal status`,
  );
  const ms = Date.now() - started.submittedAtMs;
  recordTiming007(`SC-007 ${label}`, ms, {
    status: view.status,
    pages: view.pageCount ?? null,
    files: view.fileCount,
  });
  return { ...started, view, ms };
}

// ---------------------------------------------------------------------------------------------------------
// Review helpers
// ---------------------------------------------------------------------------------------------------------

export const proposalsOf = (
  review: ImportReview,
  recordType?: string,
  groupId?: string,
): ProposalView[] =>
  review.proposals.filter(
    (p) =>
      (recordType === undefined || p.recordType === recordType) &&
      (groupId === undefined || p.groupId === groupId),
  );

export const valueOf = (p: ProposalView, field: string): string | undefined =>
  p.fields[field]?.value;

/** The only proposal of a type (fails the test when there are none or several). */
export function oneProposal(
  review: ImportReview,
  recordType: string,
  groupId?: string,
): ProposalView {
  const found = proposalsOf(review, recordType, groupId);
  if (found.length !== 1)
    throw new Error(`Expected one ${recordType} proposal, found ${found.length}`);
  return found[0]!;
}

export interface Decision {
  readonly ok: boolean;
  readonly status: number;
  readonly proposal?: ProposalView;
  readonly error?: ImportErr;
}

/**
 * Accepts a proposal. On `ACKNOWLEDGEMENT_REQUIRED` it ticks the listed fields ("Checked") and accepts again; a 400
 * (manual-entry validation) is returned to the caller, never retried.
 */
export async function acceptProposal(
  s: PetsSuite,
  importId: string,
  p: Pick<ProposalView, 'proposalId' | 'version'>,
  extra: Record<string, unknown> = {},
): Promise<Decision> {
  let current = p;
  let res = await patchProposal(s, importId, current, { ...extra, decision: 'accepted' });
  if (res.status === 409 && res.body.code === 'ACKNOWLEDGEMENT_REQUIRED') {
    const fields = res.body.details?.fields ?? [];
    const ticked = await patchProposal(s, importId, current, { ...extra, acknowledge: fields });
    if (ticked.status !== 200)
      return {
        ok: false,
        status: ticked.status,
        error: ticked.body,
        proposal: current as ProposalView,
      };
    current = ticked.body;
    res = await patchProposal(s, importId, current, { decision: 'accepted' });
  }
  return res.status === 200
    ? { ok: true, status: 200, proposal: res.body }
    : { ok: false, status: res.status, error: res.body, proposal: current as ProposalView };
}

export async function rejectProposal(
  s: PetsSuite,
  importId: string,
  p: Pick<ProposalView, 'proposalId' | 'version'>,
): Promise<Decision> {
  const res = await patchProposal(s, importId, p, { decision: 'rejected' });
  return res.status === 200
    ? { ok: true, status: 200, proposal: res.body }
    : { ok: false, status: res.status, error: res.body };
}

/**
 * Decides every undecided proposal: accepted when it can be (acknowledging flagged fields), else rejected.
 * Returns the proposal ids it accepted. Used to reach a confirmable review without testing each field.
 */
export async function decideAll(
  s: PetsSuite,
  importId: string,
  options: { rejectTypes?: readonly string[] } = {},
): Promise<{ accepted: string[]; rejected: string[] }> {
  const review = await mustReview(s, importId);
  const accepted: string[] = [];
  const rejected: string[] = [];
  for (const p of review.proposals) {
    if (p.decision !== 'undecided') continue;
    if (options.rejectTypes?.includes(p.recordType) === true) {
      const r = await rejectProposal(s, importId, p);
      if (!r.ok) throw new Error(`Reject answered ${r.status}`);
      rejected.push(p.proposalId);
      continue;
    }
    const a = await acceptProposal(s, importId, p);
    if (a.ok) accepted.push(p.proposalId);
    else {
      const r = await rejectProposal(s, importId, a.proposal ?? p);
      if (!r.ok) throw new Error(`Reject after refused accept answered ${r.status}`);
      rejected.push(p.proposalId);
    }
  }
  return { accepted, rejected };
}

/** Records created or merged by a confirmed import (from the proposals' results), tracked for deletion. */
export async function trackConfirmed(
  suite: ImportsSuite,
  importId: string,
  petIdOf: (p: ProposalView) => string | undefined,
): Promise<{ recordIds: string[]; petIds: string[] }> {
  const review = await mustReview(suite.s, importId);
  const recordIds: string[] = [];
  const petIds: string[] = [];
  for (const p of review.proposals) {
    const rid = p.result?.createdRecordId;
    const pet = petIdOf(p);
    if (rid !== undefined && pet !== undefined) {
      suite.records.trackRecord(pet, rid);
      recordIds.push(rid);
    }
    if (p.result?.createdPetId !== undefined) petIds.push(p.result.createdPetId);
  }
  return { recordIds, petIds };
}

/** Group id -> pet id from the review (assignment of the group, else the matched pet). */
export function groupPets(review: ImportReview): Map<string, string> {
  const out = new Map<string, string>();
  for (const g of review.import.groups ?? []) {
    const pet = g.assignment?.kind === 'pet' ? g.assignment.petId : g.matchedPetId;
    if (pet !== undefined) out.set(g.groupId, pet);
  }
  return out;
}

/** Documents linked to a record (the kept originals of an import), tracked for deletion. */
export async function trackLinkedDocs(
  suite: ImportsSuite,
  petId: string,
  recordId: string,
): Promise<string[]> {
  const rec = await getRecord(suite.s, petId, recordId);
  const docs = (rec.body.documents as { docId?: string }[]).flatMap((d) =>
    typeof d.docId === 'string' ? [d.docId] : [],
  );
  for (const id of docs) suite.docs.track(id);
  return docs;
}

// ---------------------------------------------------------------------------------------------------------
// Import tracker (discard what a suite left)
// ---------------------------------------------------------------------------------------------------------

export interface ImportTracker {
  track(importId: string): void;
  /** Discards every tracked import that can still be discarded (confirmed ones expire by TTL). Never throws. */
  cleanup(): Promise<void>;
  readonly ids: readonly string[];
}

export function importTracker(s: PetsSuite): ImportTracker {
  const ids: string[] = [];
  return {
    ids,
    track: (importId) => void ids.push(importId),
    async cleanup() {
      for (const importId of [...ids].reverse()) {
        try {
          const got = await getImport(s, importId);
          if (got.status !== 200) continue;
          if (got.body.status === 'confirmed' || got.body.status === 'confirming') continue;
          const res = await discardImport(s, importId, got.body.version);
          if (![204, 404, 409].includes(res.status))
            console.error(`[T036] import cleanup answered ${res.status} (${importId})`);
        } catch (e) {
          console.error(`[T036] import cleanup failed (${importId}): ${(e as Error).message}`);
        }
      }
      ids.length = 0;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------
// Pets: Rex, Max (chip 901), Luna
// ---------------------------------------------------------------------------------------------------------

/** Sets (or replaces) the microchip of a pet: PUT without If-Match creates, with the stored version updates. */
export async function setChip(s: PetsSuite, petId: string, number: string): Promise<void> {
  const got = await getPet(s, petId);
  const current = got.body.identification as { number?: string; version?: number } | undefined;
  if (current?.number === number) return;
  const res = await api(s.rt, 'PUT', `/v1/pets/${petId}/identification`, {
    token: token(s),
    body: { type: 'microchip', number },
    headers: current?.version === undefined ? {} : ifMatch(current.version),
  });
  if (res.status !== 200) throw new Error(`Identification PUT answered ${res.status}`);
}

/** Removes the stored identification of a pet (no-op when there is none). Never throws. */
export async function clearChip(s: PetsSuite, petId: string): Promise<void> {
  try {
    const got = await getPet(s, petId);
    const current = got.body.identification as { version?: number } | undefined;
    if (current?.version === undefined) return;
    await api(s.rt, 'DELETE', `/v1/pets/${petId}/identification`, {
      token: token(s),
      headers: ifMatch(current.version),
    });
  } catch (e) {
    console.error(`[T036] chip cleanup failed (${petId}): ${(e as Error).message}`);
  }
}

export async function chipOf(s: PetsSuite, petId: string): Promise<string | undefined> {
  const got = await getPet(s, petId);
  return (got.body.identification as { number?: string } | undefined)?.number;
}

export { todayOf, ZONE };

// ---------------------------------------------------------------------------------------------------------
// Table, quota, logs
// ---------------------------------------------------------------------------------------------------------

type Item = Record<string, unknown> & { PK?: string; SK?: string };

/** Every item of the import partition (strongly consistent): META, FILE#, PAGE#, PROP#, RPROP#. */
export async function importItems(rt: IdentityRuntime, importId: string): Promise<Item[]> {
  const out: Item[] = [];
  let key: Record<string, unknown> | undefined;
  do {
    const res = await rt.ddb.send(
      new QueryCommand({
        TableName: rt.tableName,
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': `IMPORT#${importId}` },
        ConsistentRead: true,
        ...(key !== undefined && { ExclusiveStartKey: key }),
      }),
    );
    out.push(...((res.Items ?? []) as Item[]));
    key = res.LastEvaluatedKey;
  } while (key !== undefined);
  return out;
}

export const itemsWith = (items: Item[], prefix: string): Item[] =>
  items.filter((i) => typeof i.SK === 'string' && i.SK.startsWith(prefix));

export interface QuotaBody {
  importsCounted: number;
  importsCommitted: number;
  pages: number;
}

/** `USER#<sub>/QUOTA#<yyyy-mm>` of the current month in the owner's zone (0 everywhere when absent). */
export async function readQuota(s: PetsSuite): Promise<QuotaBody> {
  const out = await s.rt.ddb.send(
    new GetCommand({
      TableName: s.rt.tableName,
      Key: { PK: `USER#${sub(s)}`, SK: `QUOTA#${todayOf(ZONE).slice(0, 7)}` },
      ConsistentRead: true,
    }),
  );
  const n = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0);
  return {
    importsCounted: n(out.Item?.importsCounted),
    importsCommitted: n(out.Item?.importsCommitted),
    pages: n(out.Item?.pages),
  };
}

/** The same text rendered anywhere in a JSON value (privacy checks: no owner string in stored items or reads). */
export const containsText = (value: unknown, needle: string): boolean =>
  JSON.stringify(value).toLowerCase().includes(needle.toLowerCase());

/**
 * Log events of a function containing every term (CloudWatch Logs through the AWS CLI), newest window of `sinceMs`.
 * Polled by the caller: logs arrive a few seconds late.
 */
export async function logEvents(
  rt: IdentityRuntime,
  functionName: string,
  terms: readonly string[],
  sinceMs: number,
): Promise<string[]> {
  const pattern = terms.map((t) => `"${t}"`).join(' ');
  try {
    const { stdout } = await execFileAsync(
      'aws',
      [
        'logs',
        'filter-log-events',
        '--log-group-name',
        `/aws/lambda/${functionName}`,
        '--start-time',
        String(sinceMs),
        '--filter-pattern',
        // cmd.exe-safe quoting on Windows (the shell option joins the arguments)
        process.platform === 'win32' ? `"${pattern.replaceAll('"', '\\"')}"` : pattern,
        '--region',
        rt.region,
        '--output',
        'json',
      ],
      { maxBuffer: 10_000_000, shell: process.platform === 'win32' },
    );
    const parsed = JSON.parse(stdout) as { events?: { message: string }[] };
    return (parsed.events ?? []).map((e) => e.message);
  } catch (e) {
    const text = `${(e as Error).message} ${(e as { stderr?: string }).stderr ?? ''}`;
    if (text.includes('ResourceNotFoundException')) return [];
    throw e;
  }
}

/** Name of a deployed function of the stack (`truffe-pet-health-<env>-<name>`). */
export const functionNameOf = (rt: IdentityRuntime, name: string): string => {
  const env = /^truffe-pet-health-(.+)-main$/.exec(rt.tableName)?.[1] ?? 'dev';
  return `truffe-pet-health-${env}-${name}`;
};

/** SES calls of a run: the mailer log lines of `import-worker` must show a skip and never a send. */
export const SES_SEND_EVENTS = ['EmailSent', 'MailSent', 'SesSend', 'ImportEmailSent'] as const;

/** Lifecycle rules of a bucket (AWS CLI); undefined when the bucket has none. */
export async function s3Lifecycle(
  rt: IdentityRuntime,
  bucket: string,
): Promise<
  {
    ID?: string;
    Status?: string;
    Filter?: { Prefix?: string };
    Prefix?: string;
    Expiration?: { Days?: number };
  }[]
> {
  try {
    const { stdout } = await execFileAsync(
      'aws',
      [
        's3api',
        'get-bucket-lifecycle-configuration',
        '--bucket',
        bucket,
        '--region',
        rt.region,
        '--output',
        'json',
      ],
      { maxBuffer: 5_000_000, shell: process.platform === 'win32' },
    );
    return (JSON.parse(stdout) as { Rules?: never[] }).Rules ?? [];
  } catch (e) {
    if (
      `${(e as Error).message}${(e as { stderr?: string }).stderr ?? ''}`.includes(
        'NoSuchLifecycleConfiguration',
      )
    )
      return [];
    throw e;
  }
}

/** The local date (owner zone) of an instant. */
export const localDateOf = (iso: string, zone = ZONE): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));

/** A second session of the same user (another device): a new sign-in, other tokens, same account. */
export async function secondSession(s: PetsSuite): Promise<PetsSuite> {
  const tokens = expectTokens(await srpSignIn(s.rt, s.user.user.email, s.user.user.password));
  return { ...s, user: { ...s.user, tokens } };
}
