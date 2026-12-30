/**
 * Helpers of the 009 acceptance suites (rabies validity, public rules, rules administration, re-verification) [T042].
 * Written now, RUN in T048 (CL-32). Reuses the 008 harness (tests/acceptance/governance/helpers.ts and what it
 * re-exports):
 *  - the ONE main user of the run (shared state file, 0 or 1 sign-up) and its fixed pet "Rex" (never deleted);
 *  - ONE staff user for the run (1 sign-up, TOTP, stored in the isolated-user pool: the global teardown deletes it).
 *    `startStaff` already carries the TOTP retry (next 30 s window, bounded at 70 s by `freshTotp`). The staff user is
 *    also the "other account" of the cross-account 404. Sign-ups per run: <= 2, target 1 (staff) when 005/007/008 ran.
 *  - the e-mail addresses of both users come from the QA base address of the environment (plus-addressed), never a
 *    real address.
 *
 * Dev rules data (CL-32): `ensureDevBaseline()` creates, synthetic-verifies, runs and publishes the baseline version
 * (`2026.1` from the bundled seed) ONLY when nothing is published; later runs reuse it. Each run may publish ONE further
 * version, always with `effectiveFrom = 2099-12-31` so that today's results never change (`spendFuturePublication`).
 * The suites never read a status for 2099-12-31 (the status date is capped at today + 5 years, BUG-T038-1): the scheduled
 * version is proved through the back office overview (`scheduled`) and the public page (`upcoming`).
 * Every suite refuses a table whose name has no `-dev-` (ADR-0016 shared account). Never run in CI, never on prod.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import {
  ReferenceCaseSchema,
  runReferenceCases,
  type ReferenceCase,
  type RunSummary as EngineRunSummary,
} from '@truffe-pet-health/rules-engine';
import { AdminMeSchema } from '@truffe-pet-health/shared/api/admin';
import {
  PublicRulesSchema,
  RabiesStatusSchema,
  RulesOverviewSchema,
  RulesVersionViewSchema,
  RunResultSchema,
  type PublicRules,
  type RabiesStatus,
  type RulesOverview,
  type RulesVersionView,
  type RunResult,
} from '@truffe-pet-health/shared/api/rules';
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { expect } from 'vitest';

import {
  ZONE,
  api,
  createPet,
  getPet,
  ifMatch,
  setStaffRoles,
  sleep,
  staffReq,
  todayOf,
  token,
  CREATE_PACE_MS,
  type ApiResult,
  type GRes,
  type IdentityRuntime,
  type PetsSuite,
  type StaffSession,
} from '../governance/helpers.ts';

export * from '../governance/helpers.ts';

// ---------------------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------------------

/** Source written on every dev verification: never a legal verification (CL-32). */
export const DEV_SOURCE = 'DEV ACCEPTANCE (synthetic, not a legal verification)';
/** Effective date of the one further version a run publishes (never read through `?date=`). */
export const FUTURE_EFFECTIVE = '2099-12-31';
export const FUTURE_PUBLICATIONS_PER_RUN = 1;
/** The correct ULID shape of a pet that does not exist. */
export const UNKNOWN_PET_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

/** Contract error body of the rules routes. */
export interface RulesErr {
  code?: string;
  message?: string;
  details?: {
    reason?: string;
    version?: string;
    current?: unknown;
    issues?: { path: string | (string | number)[]; code: string }[];
  };
}

export type RRes<T> = ApiResult<T & RulesErr>;

export const parisToday = (): string => todayOf(ZONE);

/** Dev guard: the suites write rules data, so they refuse any table that is not a dev one. */
export function assertDevTable(rt: IdentityRuntime): void {
  if (!rt.tableName.includes('-dev-'))
    throw new Error(
      `Refusing to run: table "${rt.tableName}" has no "-dev-" (the 009 acceptance publishes synthetic rules data).`,
    );
}

/** `details.issues[].code` of a rules error body. */
export const codesOf = (body: RulesErr): string[] =>
  (body.details?.issues ?? []).map((i) => i.code);

export const pathsOf = (body: RulesErr): string[] =>
  (body.details?.issues ?? []).map((i) => (Array.isArray(i.path) ? i.path.join('.') : i.path));

// ---------------------------------------------------------------------------------------------------------
// Staff access
// ---------------------------------------------------------------------------------------------------------

/**
 * Makes sure the staff user holds `rules-editor` or `admin` (what every editing step needs). Roles already held are
 * kept (a removal closes within 60 s, an addition is immediate): `rules-editor` when the group exists, else `admin`.
 */
export async function useRulesEditorRole(st: StaffSession): Promise<void> {
  const me = await staffReq<{ roles?: string[] }>(st, 'GET', '/v1/admin/me');
  const roles = me.status === 200 ? AdminMeSchema.parse(me.body).roles : [];
  if (roles.includes('rules-editor') || roles.includes('admin')) return;
  await setStaffRoles(st, [st.hasRulesEditor ? 'rules-editor' : 'admin']);
}

// ---------------------------------------------------------------------------------------------------------
// Rules administration calls
// ---------------------------------------------------------------------------------------------------------

export const draftPath = (version: string, suffix = ''): string =>
  `/v1/admin/rules/drafts/${version}${suffix}`;

export async function getOverview(st: StaffSession): Promise<RulesOverview> {
  const res = await staffReq<unknown>(st, 'GET', '/v1/admin/rules');
  if (res.status !== 200)
    throw new Error(`GET /v1/admin/rules answered ${res.status} ${JSON.stringify(res.body)}`);
  return RulesOverviewSchema.parse(res.body);
}

export async function getVersionView(st: StaffSession, version: string): Promise<RulesVersionView> {
  const res = await staffReq<unknown>(st, 'GET', `/v1/admin/rules/versions/${version}`);
  if (res.status !== 200)
    throw new Error(`GET version ${version} answered ${res.status} ${JSON.stringify(res.body)}`);
  return RulesVersionViewSchema.parse(res.body);
}

export const createDraftRaw = (st: StaffSession, basedOn?: string): Promise<RRes<unknown>> =>
  staffReq<RulesErr>(st, 'POST', '/v1/admin/rules/drafts', {
    ...(basedOn !== undefined && { body: { basedOn } }),
  });

export const putDraftRaw = (
  st: StaffSession,
  version: string,
  content: unknown,
  rowVersion: number,
  reason?: string,
): Promise<RRes<unknown>> =>
  staffReq<RulesErr>(st, 'PUT', draftPath(version), {
    body: { content, ...(reason !== undefined && { reason }) },
    headers: ifMatch(rowVersion),
  });

export const deleteDraftRaw = (
  st: StaffSession,
  version: string,
  rowVersion: number,
): Promise<RRes<unknown>> =>
  staffReq<RulesErr>(st, 'DELETE', draftPath(version), {
    headers: ifMatch(rowVersion),
  });

export const runCasesRaw = (st: StaffSession, version: string): Promise<RRes<unknown>> =>
  staffReq<RulesErr>(st, 'POST', draftPath(version, '/runs'));

export const publishRaw = (
  st: StaffSession,
  version: string,
  rowVersion: number,
  body: { runId: string; justification?: string },
): Promise<RRes<unknown>> =>
  staffReq<RulesErr>(st, 'POST', draftPath(version, '/publish'), {
    body,
    headers: ifMatch(rowVersion),
  });

let verifyCounter = 0;
export const verifyKey = (st: StaffSession, label: string): string => {
  verifyCounter += 1;
  return `r9-${st.s.runId}-${label}-${String(verifyCounter).padStart(4, '0')}`;
};

export const verifyRaw = (
  st: StaffSession,
  version: string,
  body: { ruleCodes: string[]; source: string; note?: string },
  key = verifyKey(st, 'vf'),
): Promise<RRes<unknown>> =>
  staffReq<RulesErr>(st, 'POST', `/v1/admin/rules/versions/${version}/verifications`, {
    body,
    headers: { 'idempotency-key': key },
  });

/** Parses a draft or version view out of a raw answer (the status is asserted by the caller first). */
export const viewOf = (body: unknown): RulesVersionView => RulesVersionViewSchema.parse(body);
export const runOf = (body: unknown): RunResult => RunResultSchema.parse(body);

/** Discards the open draft, if any (a leftover of an interrupted run). Returns its id. */
export async function discardOpenDraft(st: StaffSession): Promise<string | undefined> {
  const overview = await getOverview(st);
  if (overview.draft === null) return undefined;
  const view = await getVersionView(st, overview.draft.version);
  const res = await deleteDraftRaw(st, overview.draft.version, view.rowVersion);
  if (res.status !== 204)
    throw new Error(
      `Discard of the leftover draft answered ${res.status} ${JSON.stringify(res.body)}`,
    );
  return overview.draft.version;
}

/** Deep copy of a content, safe to edit. */
export const cloneContent = (c: RulesVersionContent): RulesVersionContent =>
  structuredClone<RulesVersionContent>(c);

/** Sets the last-verified date and source of every rule (the server adds who). */
export function withVerification(
  content: RulesVersionContent,
  date: string,
  source: string,
): RulesVersionContent {
  const next = cloneContent(content);
  for (const rule of Object.values(next.rules)) rule.lastVerified = { date, source };
  return next;
}

// ---------------------------------------------------------------------------------------------------------
// Local engine run (the reference of the US-068 counts)
// ---------------------------------------------------------------------------------------------------------

let casesCache: ReferenceCase[] | undefined;

/** The bundled reference cases (`packages/rules-engine/fixtures/reference-cases/*.json`), validated. */
export function loadLocalCases(): ReferenceCase[] {
  if (casesCache !== undefined) return casesCache;
  const require = createRequire(import.meta.url);
  const root = dirname(require.resolve('@truffe-pet-health/rules-engine/package.json'));
  const dir = join(root, 'fixtures', 'reference-cases');
  casesCache = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ReferenceCaseSchema.parse(JSON.parse(readFileSync(join(dir, f), 'utf8'))));
  return casesCache;
}

export const localRun = (
  content: RulesVersionContent,
  previous: RulesVersionContent | undefined,
): EngineRunSummary => runReferenceCases(content, loadLocalCases(), previous);

/**
 * US-068 "Reference cases": the counts of the back office run are those of the same run computed locally by the
 * engine (`passed + failed = total`, same failed ids, same differing ids). The literal "48 / 2 / 3" is a unit test of
 * the runner with a built fixture set (CL-20).
 */
export function expectRunMatchesLocal(run: RunResult, local: EngineRunSummary): void {
  expect(run.passed + run.failed).toBe(run.total);
  expect({
    total: run.total,
    passed: run.passed,
    failed: run.failed,
    differs: run.differs,
  }).toEqual({
    total: local.total,
    passed: local.passed,
    failed: local.failed,
    differs: local.differs,
  });
  const ids = (
    list: readonly { caseId: string; status: string; differs: boolean }[],
    key: 'status' | 'differs',
  ) =>
    list
      .filter((r) => (key === 'status' ? r.status === 'failed' : r.differs))
      .map((r) => r.caseId)
      .sort();
  expect(ids(run.results, 'status')).toEqual(ids(local.results, 'status'));
  expect(ids(run.results, 'differs')).toEqual(ids(local.results, 'differs'));
}

// ---------------------------------------------------------------------------------------------------------
// One further publication per run
// ---------------------------------------------------------------------------------------------------------

const PUBLICATIONS_FILE = fileURLToPath(
  new URL('../../../.tmp/acceptance-009-publications.json', import.meta.url),
);

interface PublicationState {
  runId: string;
  labels: string[];
}

/**
 * Counts one publication with `effectiveFrom = 2099-12-31` for the run (`runId` of the main user) and throws when the
 * run would pass FUTURE_PUBLICATIONS_PER_RUN. Call it right BEFORE the publish request. The counter lives in `.tmp/`.
 */
export function spendFuturePublication(runId: string, label: string): number {
  let state: PublicationState = { runId, labels: [] };
  if (existsSync(PUBLICATIONS_FILE)) {
    try {
      const saved = JSON.parse(readFileSync(PUBLICATIONS_FILE, 'utf8')) as PublicationState;
      if (saved.runId === runId) state = saved;
    } catch {
      // a corrupt counter starts again
    }
  }
  if (state.labels.length + 1 > FUTURE_PUBLICATIONS_PER_RUN)
    throw new Error(
      `Publication budget exhausted (${FUTURE_PUBLICATIONS_PER_RUN} per run): ${state.labels.join(', ')}; refused "${label}".`,
    );
  state = { ...state, labels: [...state.labels, label] };
  mkdirSync(dirname(PUBLICATIONS_FILE), { recursive: true });
  writeFileSync(PUBLICATIONS_FILE, JSON.stringify(state), 'utf8');
  return state.labels.length;
}

// ---------------------------------------------------------------------------------------------------------
// Dev baseline
// ---------------------------------------------------------------------------------------------------------

export interface DevBaseline {
  /** The version in force on dev (first published one, `2026.1` on a fresh dev). */
  version: string;
  effectiveFrom: string;
  /** True when this call published it (it did not exist). */
  created: boolean;
}

/**
 * Makes sure a version is published on dev. Nothing published: creates the draft from the bundled seed, sets every
 * rule's last-verified date to today with DEV_SOURCE, runs the cases and publishes it (the seed passes every case, a
 * justification is only sent if a run fails). Something published: nothing is written. The staff user needs
 * `rules-editor` or `admin` (call `useRulesEditorRole` first).
 */
export async function ensureDevBaseline(st: StaffSession): Promise<DevBaseline> {
  assertDevTable(st.s.rt);
  let overview = await getOverview(st);
  const first = [...overview.versions].sort((a, b) =>
    a.effectiveFrom.localeCompare(b.effectiveFrom),
  )[0];
  if (first !== undefined) {
    const current = overview.current ?? first.version;
    const view = await getVersionView(st, current);
    return { version: current, effectiveFrom: view.content.effectiveFrom, created: false };
  }
  let draftId = overview.draft?.version;
  if (draftId === undefined) {
    const res = await createDraftRaw(st);
    if (res.status !== 201)
      throw new Error(`Baseline draft creation answered ${res.status} ${JSON.stringify(res.body)}`);
    draftId = viewOf(res.body).version;
  }
  const draft = await getVersionView(st, draftId);
  const saved = await putDraftRaw(
    st,
    draftId,
    withVerification(draft.content, parisToday(), DEV_SOURCE),
    draft.rowVersion,
    'T048 acceptance: synthetic dev baseline',
  );
  if (saved.status !== 200)
    throw new Error(`Baseline draft save answered ${saved.status} ${JSON.stringify(saved.body)}`);
  const run = await runCasesRaw(st, draftId);
  if (run.status !== 201)
    throw new Error(`Baseline run answered ${run.status} ${JSON.stringify(run.body)}`);
  const result = runOf(run.body);
  const after = await getVersionView(st, draftId);
  const published = await publishRaw(st, draftId, after.rowVersion, {
    runId: result.runId,
    ...(result.failed > 0 && { justification: 'DEV ACCEPTANCE baseline (synthetic data)' }),
  });
  if (published.status !== 200)
    throw new Error(
      `Baseline publication answered ${published.status} ${JSON.stringify(published.body)}`,
    );
  overview = await getOverview(st);
  return {
    version: draftId,
    effectiveFrom: viewOf(published.body).content.effectiveFrom,
    created: true,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Public rules page
// ---------------------------------------------------------------------------------------------------------

/** `GET /v1/public/rules?lang=` WITHOUT a token. */
export async function getPublicRaw(
  rt: IdentityRuntime,
  lang: 'fr' | 'en',
): Promise<ApiResult<unknown>> {
  return api<unknown>(rt, 'GET', `/v1/public/rules?lang=${lang}`);
}

export async function getPublic(rt: IdentityRuntime, lang: 'fr' | 'en'): Promise<PublicRules> {
  const res = await getPublicRaw(rt, lang);
  if (res.status !== 200) throw new Error(`GET /v1/public/rules answered ${res.status}`);
  return PublicRulesSchema.parse(res.body);
}

// ---------------------------------------------------------------------------------------------------------
// Rabies status and the pets of the suites
// ---------------------------------------------------------------------------------------------------------

export const rabiesPath = (petId: string, date?: string): string =>
  `/v1/pets/${petId}/rabies-status${date === undefined ? '' : `?date=${date}`}`;

export const readRabiesRaw = (
  s: PetsSuite,
  petId: string,
  date?: string,
): Promise<ApiResult<unknown>> =>
  api<unknown>(s.rt, 'GET', rabiesPath(petId, date), { token: token(s) });

/** The status of a pet for a date (200 expected, parsed with the contract schema). Never pass 2099-12-31. */
export async function readRabies(
  s: PetsSuite,
  petId: string,
  date?: string,
): Promise<RabiesStatus> {
  if (date !== undefined && date > '2060-12-31')
    throw new Error(
      `Refusing to read the rabies status for ${date}: the date is capped at today + 5 years (CL-10).`,
    );
  const res = await readRabiesRaw(s, petId, date);
  if (res.status !== 200)
    throw new Error(
      `rabies-status ${date ?? 'today'} answered ${res.status} ${JSON.stringify(res.body)}`,
    );
  return RabiesStatusSchema.parse(res.body);
}

export const checkOf = (
  status: RabiesStatus,
  ruleCode: string,
  vaccinationId?: string,
): RabiesStatus['checks'][number] | undefined =>
  status.checks.find(
    (c) =>
      c.ruleCode === ruleCode && (vaccinationId === undefined || c.vaccinationId === vaccinationId),
  );

/** A 15-digit microchip number, distinct per run and per pet. */
export function chipNumber(runId: string, n: number): string {
  const part = String(Number.parseInt(runId.slice(0, 6), 16) % 1_000_000).padStart(6, '0');
  return `25026989${part}${String(n % 10)}`;
}

export interface BackgroundPet {
  petId: string;
  name: string;
  chip: string;
}

export interface PetFacts {
  name: string;
  /** `{ date }` or `{ month, approximate: true }`. */
  birthDate?: Record<string, unknown>;
  identification?: { type: 'microchip' | 'tattoo'; number: string; date: string };
}

/** Creates a dog (201 expected, paced) with the given facts. Deleted by the suite's afterAll through `deletePets`. */
export async function createFactsPet(s: PetsSuite, facts: PetFacts): Promise<BackgroundPet> {
  const res = await createPet(s, {
    name: facts.name,
    species: 'dog',
    ...(facts.birthDate !== undefined && { birthDate: facts.birthDate }),
    ...(facts.identification !== undefined && { identification: facts.identification }),
  });
  if (res.status !== 201)
    throw new Error(
      `Creation of the pet ${facts.name} answered ${res.status} ${JSON.stringify(res.body)}`,
    );
  await sleep(CREATE_PACE_MS);
  return { petId: res.body.pet.petId, name: facts.name, chip: facts.identification?.number ?? '' };
}

/** Patches the birth date of a pet. */
export async function setBirthDate(
  s: PetsSuite,
  petId: string,
  birthDate: Record<string, unknown>,
): Promise<void> {
  const got = await getPet(s, petId);
  const res = await api(s.rt, 'PATCH', `/v1/pets/${petId}`, {
    token: token(s),
    body: { birthDate },
    headers: ifMatch(got.body.pet.version),
  });
  if (res.status !== 200)
    throw new Error(`Birth date PATCH answered ${res.status} ${JSON.stringify(res.body)}`);
}

/** PUT identification: creates without a stored one, else updates with its version. */
export async function putIdentification(
  s: PetsSuite,
  petId: string,
  ident: { type: 'microchip' | 'tattoo'; number: string; date: string },
): Promise<void> {
  const got = await getPet(s, petId);
  const current = got.body.identification as { version?: number } | undefined;
  const res = await api(s.rt, 'PUT', `/v1/pets/${petId}/identification`, {
    token: token(s),
    body: ident,
    headers: current?.version === undefined ? {} : ifMatch(current.version),
  });
  if (res.status !== 200)
    throw new Error(`Identification PUT answered ${res.status} ${JSON.stringify(res.body)}`);
}

export async function removeIdentification(s: PetsSuite, petId: string): Promise<void> {
  const got = await getPet(s, petId);
  const current = got.body.identification as { version?: number } | undefined;
  if (current?.version === undefined) return;
  const res = await api(s.rt, 'DELETE', `/v1/pets/${petId}/identification`, {
    token: token(s),
    headers: ifMatch(current.version),
  });
  if (res.status !== 200 && res.status !== 204)
    throw new Error(`Identification DELETE answered ${res.status} ${JSON.stringify(res.body)}`);
}

/** A rabies vaccination body for the 005 records API (no booster reminder unless `over` adds one). */
export const rabiesRecord = (
  date: string,
  validUntil?: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> => ({
  category: 'vaccination',
  date,
  valences: ['rabies'],
  booster: null,
  ...(validUntil !== undefined && { validUntil }),
  ...over,
});

/** Deletes the pets a suite created (the fixed pet "Rex" is never passed here). Never throws. */
export async function deletePets(
  s: PetsSuite | undefined,
  pets: readonly BackgroundPet[],
): Promise<void> {
  if (s === undefined) return;
  for (const p of pets) {
    try {
      const res = await api(s.rt, 'POST', `/v1/pets/${p.petId}/deletion`, {
        token: token(s),
        body: { confirmName: p.name },
      });
      if (res.status >= 300) console.error(`[T042] pet ${p.name} deletion answered ${res.status}`);
    } catch (e) {
      console.error(`[T042] pet ${p.name} deletion failed: ${(e as Error).message}`);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------
// Staleness job and audit
// ---------------------------------------------------------------------------------------------------------

export interface StalenessOutcome {
  published: boolean;
  versionId?: string;
  stale: number;
  recipients: number;
  written: number;
}

export const stalenessFunctionName = (rt: IdentityRuntime): string => {
  const override = process.env.ACCEPTANCE_STALENESS_FUNCTION?.trim();
  if (override !== undefined && override !== '') return override;
  const env = /^truffe-pet-health-(.+)-main$/.exec(rt.tableName)?.[1] ?? 'dev';
  return `truffe-pet-health-${env}-rules-staleness-job`;
};

const STALENESS_TIMEOUT_MS = 60_000;
let lambda: LambdaClient | undefined;

/** Invokes `rules-staleness-job` ONCE with the real clock and an explicit timeout (no `asOf`: nothing is faked). */
export async function invokeStalenessJob(rt: IdentityRuntime): Promise<StalenessOutcome> {
  lambda ??= new LambdaClient({ region: rt.region });
  const res = await lambda.send(
    new InvokeCommand({ FunctionName: stalenessFunctionName(rt), Payload: Buffer.from('{}') }),
    { abortSignal: AbortSignal.timeout(STALENESS_TIMEOUT_MS) },
  );
  const text = res.Payload === undefined ? '' : Buffer.from(res.Payload).toString('utf8');
  if (res.FunctionError !== undefined)
    throw new Error(`rules-staleness-job failed: ${text.slice(0, 300)}`);
  return JSON.parse(text) as StalenessOutcome;
}

/** Audit entries of an actor with this action (GSI1 by actor; eventually consistent: callers poll). */
export async function auditEntries(
  rt: IdentityRuntime,
  actorSub: string,
  action: string,
): Promise<Record<string, unknown>[]> {
  const out = await rt.ddb.send(
    new QueryCommand({
      TableName: rt.auditTableName,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': `ACTOR#${actorSub}` },
    }),
  );
  return (out.Items ?? []).filter((i) => i.action === action);
}

export type { GRes };
