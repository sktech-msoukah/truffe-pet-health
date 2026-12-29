/**
 * Helpers of the 008 acceptance suites (AI governance, allowance, feedback) [T032]. Written now, RUN in T038 (CL-30).
 * Reuses the 007 harness (tests/acceptance/imports/helpers.ts and what it re-exports):
 *  - the ONE main user of the run (shared state file in `.tmp/`, `startImports`), DISC-2 acknowledgement, the fake-extractor
 *    guard (`startImports` reads the SSM parameter in the suite's beforeAll, `whenFake` skips the test otherwise),
 *    fixed pet "Rex" (never deleted), trackers that discard imports and delete the records a suite created.
 *  - ONE staff user for the whole 008 run (1 sign-up, stored in the isolated-user pool of 004 so the global teardown
 *    deletes it; its TOTP secret lives in `.tmp/acceptance-008-staff.json`). It is also the "second existing user" of the
 *    pause steps. Its Cognito group memberships are changed with the maintainer credentials, as in the 002 back office
 *    acceptance (ACCEPTANCE_STAFF_BOOTSTRAP=1). The groups are NEVER created here: they must exist (OQ-7).
 *  - runtime AI configuration saved before the suite and restored serially in afterAll with retry (`AiConfigSession`),
 *    quota counters seeded and restored (`QuotaSeed`), and a persisted import-create budget (`spendImportCreate`).
 * Nothing here opens a Bedrock window, sets RUN_BEDROCK or imports the Bedrock SDK (R-23). Never run in CI, never on prod.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AdminAddUserToGroupCommand,
  AdminListGroupsForUserCommand,
  AdminRemoveUserFromGroupCommand,
  GetGroupCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { AdminMeSchema } from '@truffe-pet-health/shared/api/admin';
import type { AiConfigView } from '@truffe-pet-health/shared/api/ai-config';
import type {
  FeedbackCreated,
  FeedbackDetail,
  FeedbackPage,
  FeedbackPageUrl,
} from '@truffe-pet-health/shared/api/feedback';
import type { ImportAllowance } from '@truffe-pet-health/shared/api/imports';
import { MfaSetupResponseSchema } from '@truffe-pet-health/shared/api/me';
import { keys } from '@truffe-pet-health/shared/model/keys';

import { loadIdentityAcceptanceEnv } from '../../support/env.ts';
import {
  ISOLATED_STATE_FILE,
  acknowledgePending,
  api,
  createCodeSource,
  createConfirmedUser,
  expectTokens,
  freshTotp,
  ifMatch,
  newRunId,
  pollUntil,
  readIsolatedState,
  resolveRuntime,
  sleep,
  srpSignIn,
  todayOf,
  token,
  ZONE,
  type ApiResult,
  type IdentityRuntime,
  type PetsSuite,
} from '../imports/helpers.ts';

export * from '../imports/helpers.ts';

// ---------------------------------------------------------------------------------------------------------
// Constants and wire types
// ---------------------------------------------------------------------------------------------------------

/** The 002 back office precondition (OQ-7): groups exist and the maintainer profile may add users to them. */
export const staffBootstrapEnabled = (): boolean =>
  process.env.ACCEPTANCE_STAFF_BOOTSTRAP?.trim() === '1';

export const STAFF_BOOTSTRAP_MESSAGE =
  'no staff bootstrap configured. Set ACCEPTANCE_STAFF_BOOTSTRAP=1 once the groups support, rules-editor and admin ' +
  'exist and the maintainer profile may add users to groups (OQ-7, runbook T060).';

/** Whole-run bound of POST /v1/imports calls of the main user (20 creates per hour per account; CL-30). */
export const IMPORT_CREATE_BUDGET = 6;

export type StaffRole = 'support' | 'rules-editor' | 'admin';
const ALL_ROLES: readonly StaffRole[] = ['support', 'rules-editor', 'admin'];

export interface GovIssue {
  path: string | (string | number)[];
  code: string;
  params?: Record<string, unknown>;
}

export interface GovErr {
  code?: string;
  message?: string;
  details?: {
    reason?: string;
    limit?: string;
    max?: number;
    used?: number;
    resetsOn?: string;
    resumesOn?: string;
    issues?: GovIssue[];
    current?: unknown;
  };
}

export type GRes<T> = ApiResult<T & GovErr>;

/** `details.issues[].code` of an error body. */
export const issueCodes = (body: GovErr): string[] =>
  (body.details?.issues ?? []).map((i) => i.code);

export const issuePaths = (body: GovErr): string[] =>
  (body.details?.issues ?? []).map((i) =>
    Array.isArray(i.path) ? i.path.join('.') : String(i.path),
  );

/** Retries `fn` (it throws to ask for another attempt). Bounded: `attempts` x `delayMs`. */
export async function retryAsync<T>(
  what: string,
  fn: () => Promise<T>,
  attempts = 5,
  delayMs = 4_000,
): Promise<T> {
  let last: unknown;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      console.warn(`[T032] ${what}: attempt ${i}/${attempts} failed: ${(e as Error).message}`);
      if (i < attempts) await sleep(delayMs);
    }
  }
  throw new Error(`${what} failed after ${attempts} attempts: ${(last as Error).message}`);
}

const canon = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canon)
    : v !== null && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, canon(x)]),
        )
      : v;
export const sameJson = (a: unknown, b: unknown): boolean =>
  JSON.stringify(canon(a)) === JSON.stringify(canon(b));

/** Local date `n` days before today in the suite zone (date fields are never scrubbed). */
export function daysAgo(n: number): string {
  const d = new Date(`${todayOf(ZONE)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------------------------------------
// Import-create budget (persisted for the whole 008 run)
// ---------------------------------------------------------------------------------------------------------

const BUDGET_FILE = fileURLToPath(
  new URL('../../../.tmp/acceptance-008-import-budget.json', import.meta.url),
);

interface BudgetState {
  sub: string;
  since: number;
  count: number;
  labels: string[];
}

/**
 * Counts one POST /v1/imports of the main user (accepted or refused: both feed the hourly throttle) and throws when the
 * run would pass IMPORT_CREATE_BUDGET inside the same hour. The counter lives in `.tmp/` so both files share it.
 */
export function spendImportCreate(sub: string, label: string): number {
  let state: BudgetState = { sub, since: Date.now(), count: 0, labels: [] };
  if (existsSync(BUDGET_FILE)) {
    try {
      const saved = JSON.parse(readFileSync(BUDGET_FILE, 'utf8')) as BudgetState;
      if (saved.sub === sub && Date.now() - saved.since < 3_600_000) state = saved;
    } catch {
      // a corrupt counter starts again
    }
  }
  if (state.count + 1 > IMPORT_CREATE_BUDGET)
    throw new Error(
      `Import-create budget exhausted (${IMPORT_CREATE_BUDGET} per run): ${state.labels.join(', ')}; refused "${label}".`,
    );
  state = { ...state, count: state.count + 1, labels: [...state.labels, label] };
  mkdirSync(dirname(BUDGET_FILE), { recursive: true });
  writeFileSync(BUDGET_FILE, JSON.stringify(state), 'utf8');
  return state.count;
}

// ---------------------------------------------------------------------------------------------------------
// Staff user (1 sign-up for the whole run, TOTP, groups by maintainer credentials)
// ---------------------------------------------------------------------------------------------------------

const STAFF_TAG = 'g8st';
const STAFF_FILE = fileURLToPath(
  new URL('../../../.tmp/acceptance-008-staff.json', import.meta.url),
);

interface StaffSecret {
  sub: string;
  secret: string;
}

function readStaffSecret(sub: string): string {
  if (!existsSync(STAFF_FILE)) return '';
  try {
    const saved = JSON.parse(readFileSync(STAFF_FILE, 'utf8')) as StaffSecret;
    return saved.sub === sub ? saved.secret : '';
  } catch {
    return '';
  }
}

function writeStaffSecret(value: StaffSecret): void {
  mkdirSync(dirname(STAFF_FILE), { recursive: true });
  writeFileSync(STAFF_FILE, JSON.stringify(value), 'utf8');
}

export interface StaffSession {
  readonly s: PetsSuite;
  secret: string;
  lastCode: string;
  /** False when the group `rules-editor` does not exist (the rules-editor steps skip). */
  hasRulesEditor: boolean;
}

export const staffSub = (st: StaffSession): string => st.s.user.user.sub ?? '';

/** Sign-in with TOTP (when MFA is on) and a fresh access token carrying the CURRENT groups. */
export async function staffSignIn(st: StaffSession): Promise<void> {
  const { rt, user } = st.s;
  const outcome = await srpSignIn(rt, user.user.email, user.user.password);
  if (outcome.kind === 'tokens') {
    user.tokens = outcome.tokens;
    return;
  }
  if (outcome.kind === 'error')
    throw new Error(`Staff sign-in failed: ${outcome.code} ${outcome.message}`);
  if (st.secret === '')
    throw new Error(
      `The staff user asks for a TOTP code but ${STAFF_FILE} holds no secret for it. Delete the isolated-user pool ` +
        `file (${ISOLATED_STATE_FILE}) and the user "${user.user.email}", then run again.`,
    );
  st.lastCode = await freshTotp(st.secret, st.lastCode);
  let res = await outcome.complete(st.lastCode);
  if (res.kind === 'error') {
    // A TOTP code already used by the previous test file (same 30 s window, state is per process) is refused by
    // Cognito: wait for the next window and sign in again (bounded: freshTotp waits at most 70 s).
    console.warn(`[T038] staff TOTP refused (${res.code}); retrying with the next window`);
    st.lastCode = await freshTotp(st.secret, st.lastCode);
    const again = await srpSignIn(rt, user.user.email, user.user.password);
    if (again.kind !== 'totp') throw new Error(`Staff sign-in retry: unexpected ${again.kind}`);
    res = await again.complete(st.lastCode);
  }
  user.tokens = expectTokens(res);
}

async function groupsOf(st: StaffSession): Promise<StaffRole[]> {
  const out = await st.s.rt.cognito.send(
    new AdminListGroupsForUserCommand({
      UserPoolId: st.s.rt.userPoolId,
      Username: st.s.user.user.email,
    }),
  );
  return (out.Groups ?? [])
    .map((g) => g.GroupName)
    .filter((g): g is StaffRole => ALL_ROLES.includes(g as StaffRole));
}

/**
 * The staff user of the run: reused from the pool when it can still sign in, else created (1 sign-up) with the 001
 * consents, DISC-1 acknowledged and TOTP MFA enabled (the staff guard answers 404 without it).
 * Throws with the OQ-7 message when `support` or `admin` do not exist. Never creates a group.
 */
export async function startStaff(): Promise<StaffSession> {
  const env = loadIdentityAcceptanceEnv();
  const rt = await resolveRuntime(env);
  const missing: string[] = [];
  for (const g of ALL_ROLES) {
    await rt.cognito
      .send(new GetGroupCommand({ UserPoolId: rt.userPoolId, GroupName: g }))
      .catch(() => void missing.push(g));
  }
  if (missing.includes('support') || missing.includes('admin'))
    throw new Error(
      `OQ-7 precondition not met: group(s) ${missing.join(', ')} unreadable. See runbook T060. Groups are never created by the suites.`,
    );
  const hasRulesEditor = !missing.includes('rules-editor');
  if (!hasRulesEditor)
    console.warn('[T032] group "rules-editor" does not exist: the rules-editor steps are skipped.');

  const saved = readIsolatedState()[STAFF_TAG];
  if (saved !== undefined) {
    const probe = await srpSignIn(rt, saved.email, saved.password);
    if (probe.kind !== 'error') {
      const st: StaffSession = {
        s: {
          rt,
          user: {
            user: { email: saved.email, password: saved.password, sub: saved.sub },
            tokens: { accessToken: '', refreshToken: '' },
          },
          emailBase: env.emailBase,
          runId: saved.runId,
          petIds: [],
        },
        secret: readStaffSecret(saved.sub),
        lastCode: '',
        hasRulesEditor,
      };
      await staffSignIn(st);
      return st;
    }
  }

  const runId = newRunId();
  const created = await createConfirmedUser(
    rt,
    createCodeSource(env, rt),
    env.emailBase,
    runId,
    STAFF_TAG,
  );
  await acknowledgePending(rt, created.tokens.accessToken);
  mkdirSync(dirname(ISOLATED_STATE_FILE), { recursive: true });
  writeFileSync(
    ISOLATED_STATE_FILE,
    JSON.stringify({
      ...readIsolatedState(),
      [STAFF_TAG]: {
        email: created.user.email,
        password: created.user.password,
        sub: created.user.sub ?? '',
        runId,
      },
    }),
    'utf8',
  );
  const st: StaffSession = {
    s: { rt, user: created, emailBase: env.emailBase, runId, petIds: [] },
    secret: '',
    lastCode: '',
    hasRulesEditor,
  };
  const setup = await api(rt, 'POST', '/v1/me/mfa/setup', {
    token: created.tokens.accessToken,
    body: { password: created.user.password },
  });
  if (setup.status !== 200) throw new Error(`MFA setup answered ${setup.status}`);
  st.secret = MfaSetupResponseSchema.parse(setup.body).secretCode;
  writeStaffSecret({ sub: created.user.sub ?? '', secret: st.secret });
  st.lastCode = await freshTotp(st.secret);
  const enable = await api(rt, 'POST', '/v1/me/mfa/enable', {
    token: created.tokens.accessToken,
    body: { password: created.user.password, code: st.lastCode },
  });
  if (enable.status !== 200) throw new Error(`MFA enable answered ${enable.status}`);
  await staffSignIn(st);
  return st;
}

/**
 * Makes the staff user's groups EXACTLY `wanted` (maintainer credentials), signs in again and waits until
 * `GET /v1/admin/me` reports exactly those roles. Additions are immediate; a removal closes within 60 s (002 contract),
 * so the wait is bounded at 100 s. With no wanted role nothing is polled.
 */
export async function setStaffRoles(st: StaffSession, wanted: readonly StaffRole[]): Promise<void> {
  const { rt } = st.s;
  const current = await groupsOf(st);
  const input = (g: StaffRole) => ({
    UserPoolId: rt.userPoolId,
    Username: st.s.user.user.email,
    GroupName: g,
  });
  for (const g of ALL_ROLES) {
    if (wanted.includes(g) && !current.includes(g))
      await rt.cognito.send(new AdminAddUserToGroupCommand(input(g)));
    if (!wanted.includes(g) && current.includes(g))
      await rt.cognito.send(new AdminRemoveUserFromGroupCommand(input(g)));
  }
  await staffSignIn(st);
  if (wanted.length === 0) return;
  const expected = [...wanted].sort().join(',');
  await pollUntil(
    `staff roles ${expected}`,
    async () => {
      const me = await staffReq<{ roles?: string[] }>(st, 'GET', '/v1/admin/me');
      if (me.status !== 200) return undefined;
      const roles = AdminMeSchema.parse(me.body).roles;
      return [...roles].sort().join(',') === expected ? true : undefined;
    },
    100_000,
    5_000,
  );
}

/** Adds roles without removing any (immediate; used before a restore). */
export async function addStaffRoles(st: StaffSession, extra: readonly StaffRole[]): Promise<void> {
  const current = await groupsOf(st);
  await setStaffRoles(st, [...new Set([...current, ...extra])]);
}

export function staffReq<T>(
  st: StaffSession,
  method: string,
  path: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<GRes<T>> {
  return api<T & GovErr>(st.s.rt, method, path, { token: token(st.s), ...options });
}

// ---------------------------------------------------------------------------------------------------------
// AI configuration (admin) with save / apply / restore
// ---------------------------------------------------------------------------------------------------------

export interface ModelSettingsDoc {
  maxOutputTokens: number;
  temperature: number;
  timeoutSeconds: number;
}

/** The editable document of `PUT /v1/admin/ai-config` (without the reason). */
export interface AiEditable {
  activeModelId: string;
  modelSettings: Record<string, ModelSettingsDoc>;
  monthlyImportQuota: number;
  spendCapUsd: number;
  fileLimits: { maxFiles: number; maxPages: number };
}

export function editableOf(v: AiConfigView): AiEditable {
  return {
    activeModelId: v.activeModelId,
    modelSettings: Object.fromEntries(
      v.models.map((m) => [
        m.modelId,
        {
          maxOutputTokens: m.settings.maxOutputTokens,
          temperature: m.settings.temperature,
          timeoutSeconds: m.settings.timeoutSeconds,
        },
      ]),
    ),
    monthlyImportQuota: v.monthlyImportQuota,
    spendCapUsd: v.spendCapUsd,
    fileLimits: { maxFiles: v.fileLimits.maxFiles, maxPages: v.fileLimits.maxPages },
  };
}

export const getAiConfig = (st: StaffSession): Promise<GRes<AiConfigView>> =>
  staffReq<AiConfigView>(st, 'GET', '/v1/admin/ai-config');

export interface AiPatch {
  activeModelId?: string;
  /** Merged over the current per-model settings. */
  modelSettings?: Record<string, ModelSettingsDoc>;
  monthlyImportQuota?: number;
  spendCapUsd?: number;
  fileLimits?: { maxFiles: number; maxPages: number };
}

/** Reads the current configuration (consistent), merges `patch`, PUTs with `If-Match` = the version read. */
export async function putAiConfig(
  st: StaffSession,
  patch: AiPatch,
  reason: string,
  version?: number,
): Promise<GRes<AiConfigView>> {
  const cur = await getAiConfig(st);
  if (cur.status !== 200) throw new Error(`GET ai-config answered ${cur.status}`);
  const doc = editableOf(cur.body);
  const next: AiEditable = {
    ...doc,
    ...(patch.activeModelId !== undefined && { activeModelId: patch.activeModelId }),
    modelSettings: { ...doc.modelSettings, ...patch.modelSettings },
    ...(patch.monthlyImportQuota !== undefined && { monthlyImportQuota: patch.monthlyImportQuota }),
    ...(patch.spendCapUsd !== undefined && { spendCapUsd: patch.spendCapUsd }),
    ...(patch.fileLimits !== undefined && { fileLimits: patch.fileLimits }),
  };
  return staffReq<AiConfigView>(st, 'PUT', '/v1/admin/ai-config', {
    body: { ...next, reason },
    headers: ifMatch(version ?? cur.body.version),
  });
}

/**
 * Save / apply / restore of the runtime AI configuration. `snapshot()` in beforeAll, `apply()` in the tests, `restore()`
 * in afterAll (serial, up to 5 attempts, ensures the admin group first). The restore writes the saved editable document
 * with `If-Match` = the current version; `no_changes` means it is already restored. Dev PUT budget of a run: <= 14
 * (rate scope admin-ai-config-sub, 30 per hour).
 */
export class AiConfigSession {
  private saved: AiEditable | undefined;
  public puts = 0;

  public constructor(public readonly st: StaffSession) {}

  public async snapshot(): Promise<AiConfigView> {
    const res = await getAiConfig(this.st);
    if (res.status !== 200) throw new Error(`GET ai-config answered ${res.status}`);
    this.saved = editableOf(res.body);
    return res.body;
  }

  public async apply(patch: AiPatch, reason: string): Promise<GRes<AiConfigView>> {
    this.puts += 1;
    return putAiConfig(this.st, patch, reason);
  }

  public async restore(): Promise<void> {
    const saved = this.saved;
    if (saved === undefined) return;
    await addStaffRoles(this.st, ['admin']);
    await retryAsync('AI configuration restore', async () => {
      const cur = await getAiConfig(this.st);
      if (cur.status !== 200) throw new Error(`GET ai-config answered ${cur.status}`);
      if (sameJson(editableOf(cur.body), saved)) return;
      const res = await staffReq<AiConfigView>(this.st, 'PUT', '/v1/admin/ai-config', {
        body: { ...saved, reason: 'T038 acceptance run: restore the saved configuration' },
        headers: ifMatch(cur.body.version),
      });
      if (res.status === 200) return;
      if (res.status === 400 && issueCodes(res.body).includes('no_changes')) return;
      if (res.status === 429) await sleep(Number(res.headers.get('retry-after') ?? '5') * 1000);
      throw new Error(`restore answered ${res.status} ${JSON.stringify(res.body)}`);
    });
    this.saved = undefined;
  }
}

/** Convenience: snapshot, apply `patch`, run `fn`, always restore. */
export async function withAiConfig<T>(
  st: StaffSession,
  patch: AiPatch,
  reason: string,
  fn: (applied: AiConfigView, session: AiConfigSession) => Promise<T>,
): Promise<T> {
  const session = new AiConfigSession(st);
  await session.snapshot();
  try {
    const res = await session.apply(patch, reason);
    if (res.status !== 200)
      throw new Error(`withAiConfig: PUT answered ${res.status} ${JSON.stringify(res.body)}`);
    return await fn(res.body, session);
  } finally {
    await session.restore();
  }
}

// ---------------------------------------------------------------------------------------------------------
// Allowance, quota seeding, spend, import pins
// ---------------------------------------------------------------------------------------------------------

export const readAllowance = (s: PetsSuite): Promise<GRes<ImportAllowance>> =>
  api<ImportAllowance & GovErr>(s.rt, 'GET', '/v1/me/import-allowance', { token: token(s) });

/** `AISPEND#<utc month>/TOTAL.spentMicroUsd` (0 when absent), strongly consistent. */
export async function readSpentMicroUsd(rt: IdentityRuntime): Promise<number> {
  const out = await rt.ddb.send(
    new GetCommand({
      TableName: rt.tableName,
      Key: keys.aiSpend(new Date().toISOString().slice(0, 7)),
      ConsistentRead: true,
    }),
  );
  const raw = (out.Item as { spentMicroUsd?: unknown } | undefined)?.spentMicroUsd;
  return typeof raw === 'number' && raw > 0 ? raw : 0;
}

/** `IMPORT#<id>/META`, strongly consistent: the pins `modelId`, `modelSettings`, `limits`, `configVersion`. */
export async function readImportMeta(
  rt: IdentityRuntime,
  importId: string,
): Promise<Record<string, unknown>> {
  const out = await rt.ddb.send(
    new GetCommand({
      TableName: rt.tableName,
      Key: { PK: `IMPORT#${importId}`, SK: 'META' },
      ConsistentRead: true,
    }),
  );
  if (out.Item === undefined) throw new Error(`META of import ${importId} not found`);
  return out.Item;
}

/** `USER#<sub>/FEEDBACK#<id>`, strongly consistent (stored attributes: expiresAt, GSI2PK, pagePermissionUntil). */
export async function readFeedbackItem(
  rt: IdentityRuntime,
  sub: string,
  feedbackId: string,
): Promise<Record<string, unknown> | undefined> {
  const out = await rt.ddb.send(
    new GetCommand({
      TableName: rt.tableName,
      Key: { PK: `USER#${sub}`, SK: `FEEDBACK#${feedbackId}` },
      ConsistentRead: true,
    }),
  );
  return out.Item;
}

/**
 * Seeds `QUOTA#<month>.importsCounted` of one user (absolute value) and restores it serially. The restore keeps what the
 * suite's own imports reserved meanwhile: restored = current - lastSeed + counted-at-first-seed.
 */
export class QuotaSeed {
  private original: number | undefined;
  private lastSeed = 0;

  public constructor(private readonly s: PetsSuite) {}

  private key() {
    return {
      PK: `USER#${this.s.user.user.sub ?? ''}`,
      SK: `QUOTA#${todayOf(ZONE).slice(0, 7)}`,
    };
  }

  private async counted(): Promise<number> {
    const out = await this.s.rt.ddb.send(
      new GetCommand({ TableName: this.s.rt.tableName, Key: this.key(), ConsistentRead: true }),
    );
    const n = (out.Item as { importsCounted?: unknown } | undefined)?.importsCounted;
    return typeof n === 'number' && n > 0 ? n : 0;
  }

  private async set(value: number): Promise<void> {
    await this.s.rt.ddb.send(
      new UpdateCommand({
        TableName: this.s.rt.tableName,
        Key: this.key(),
        UpdateExpression: 'SET #c = :n',
        ExpressionAttributeNames: { '#c': 'importsCounted' },
        ExpressionAttributeValues: { ':n': value },
      }),
    );
  }

  public async seed(value: number): Promise<void> {
    this.original ??= await this.counted();
    this.lastSeed = value;
    await this.set(value);
  }

  public async restore(): Promise<void> {
    const original = this.original;
    if (original === undefined) return;
    await retryAsync('quota restore', async () => {
      const current = await this.counted();
      await this.set(Math.max(0, current - this.lastSeed + original));
    });
    this.original = undefined;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Feedback (user side and back office)
// ---------------------------------------------------------------------------------------------------------

let feedbackCounter = 0;

/** `Idempotency-Key` (16 to 64 of `[A-Za-z0-9_-]`). */
export const feedbackKey = (s: PetsSuite, label: string): string => {
  feedbackCounter += 1;
  return `g8-${s.runId}-${label}-${String(feedbackCounter).padStart(4, '0')}`;
};

export const createFeedback = (
  s: PetsSuite,
  body: Record<string, unknown>,
  key = feedbackKey(s, 'fb'),
): Promise<GRes<FeedbackCreated>> =>
  api<FeedbackCreated & GovErr>(s.rt, 'POST', '/v1/feedback', {
    token: token(s),
    body,
    headers: { 'idempotency-key': key },
  });

export const feedbackPath = (userId: string, feedbackId: string, suffix = ''): string =>
  `/v1/admin/feedback/${userId}/${feedbackId}${suffix}`;

export const listFeedbackInbox = (
  st: StaffSession,
  query = 'status=open&limit=50',
): Promise<GRes<FeedbackPage>> => staffReq<FeedbackPage>(st, 'GET', `/v1/admin/feedback?${query}`);

export const getFeedbackDetail = (
  st: StaffSession,
  userId: string,
  feedbackId: string,
): Promise<GRes<FeedbackDetail>> =>
  staffReq<FeedbackDetail>(st, 'GET', feedbackPath(userId, feedbackId));

export const getFeedbackPageUrl = (
  st: StaffSession,
  userId: string,
  feedbackId: string,
): Promise<GRes<FeedbackPageUrl>> =>
  staffReq<FeedbackPageUrl>(st, 'GET', feedbackPath(userId, feedbackId, '/page'));

export const resolveFeedbackItem = (
  st: StaffSession,
  userId: string,
  feedbackId: string,
  version: number,
): Promise<GRes<FeedbackDetail>> =>
  staffReq<FeedbackDetail>(st, 'POST', feedbackPath(userId, feedbackId, '/resolve'), {
    headers: ifMatch(version),
  });
