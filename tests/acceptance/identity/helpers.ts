/**
 * Helpers of the identity acceptance suite (001, T054, plan D18) [US-001] [US-002] [US-003] [US-005] [US-006].
 * No address, password or key is hard-coded: the mailbox comes from ACCEPTANCE_EMAIL_BASE, passwords are random.
 * Never run in CI; needs maintainer credentials (operator policy) for AdminConfirmSignUp / AdminGetUser /
 * AdminDeleteUser and DynamoDB access.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import {
  AdminConfirmSignUpCommand,
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  AdminUpdateUserAttributesCommand,
  CognitoIdentityProviderClient,
  ConfirmSignUpCommand,
  InitiateAuthCommand,
  SignUpCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';

import type { IdentityAcceptanceEnv } from '../../support/env.ts';
import { MissingEnvError } from '../../support/env.ts';

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------------------
// Resolved runtime configuration (user pool, web client, table)
// ---------------------------------------------------------------------------------------------------------

export interface IdentityRuntime {
  readonly apiUrl: string;
  readonly region: string;
  readonly userPoolId: string;
  readonly webClientId: string;
  readonly tableName: string;
  readonly auditTableName: string;
  readonly cognito: CognitoIdentityProviderClient;
  readonly ddb: DynamoDBDocumentClient;
}

/** Reads the public runtime config (`/config.json`, D15) unless the ids are given by env overrides. */
export async function resolveRuntime(env: IdentityAcceptanceEnv): Promise<IdentityRuntime> {
  let userPoolId = env.userPoolId;
  let webClientId = env.webClientId;
  let envName = 'dev';
  if (userPoolId === undefined || webClientId === undefined) {
    const res = await fetch(`${env.webUrl}/config.json`, { signal: AbortSignal.timeout(15_000) });
    const cfg = (await res.json()) as {
      env?: string;
      cognito?: { userPoolId?: string; userPoolClientId?: string };
    };
    envName = cfg.env ?? envName;
    userPoolId ??= cfg.cognito?.userPoolId;
    webClientId ??= cfg.cognito?.userPoolClientId;
  }
  if (userPoolId === undefined || webClientId === undefined) {
    throw new MissingEnvError(
      ['ACCEPTANCE_USER_POOL_ID', 'ACCEPTANCE_WEB_CLIENT_ID'],
      'They could not be read from <SMOKE_WEB_URL>/config.json.',
    );
  }
  return {
    apiUrl: env.apiUrl,
    region: env.region,
    userPoolId,
    webClientId,
    tableName: env.tableName ?? `truffe-pet-health-${envName}-main`,
    auditTableName:
      process.env.ACCEPTANCE_AUDIT_TABLE_NAME ??
      (env.tableName !== undefined
        ? env.tableName.replace(/-main$/, '-audit')
        : `truffe-pet-health-${envName}-audit`),
    cognito: new CognitoIdentityProviderClient({ region: env.region }),
    ddb: DynamoDBDocumentClient.from(new DynamoDBClient({ region: env.region })),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Users: plus-addressed variants of the QA mailbox, random strong passwords
// ---------------------------------------------------------------------------------------------------------

export interface AcceptanceUser {
  readonly email: string;
  password: string;
  sub?: string;
}

/** `local+accept<run>-<tag>@domain`; the same address is never reused across runs. */
export function plusAddress(emailBase: string, runId: string, tag: string): string {
  const [local, domain] = emailBase.split('@') as [string, string];
  return `${local}+accept${runId}${tag}@${domain}`;
}

export const newRunId = (): string => randomBytes(3).toString('hex');

/** Random password satisfying PasswordSchema (12+ chars, letter + digit). */
export const randomPassword = (): string => `Tr${randomBytes(9).toString('base64url')}7a`;

// ---------------------------------------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------------------------------------

export interface ApiResult<T = unknown> {
  readonly status: number;
  readonly body: T;
  readonly headers: Headers;
  readonly ms: number;
}

export async function api<T = unknown>(
  rt: IdentityRuntime,
  method: string,
  path: string,
  options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<ApiResult<T>> {
  const started = performance.now();
  const res = await fetch(`${rt.apiUrl}${path}`, {
    method,
    headers: {
      ...(options.body !== undefined && { 'content-type': 'application/json' }),
      ...(options.token !== undefined && { authorization: `Bearer ${options.token}` }),
      ...options.headers,
    },
    ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  const ms = performance.now() - started;
  let body: unknown = undefined;
  if (text !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: res.status, body: body as T, headers: res.headers, ms };
}

export function p95(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
}

// ---------------------------------------------------------------------------------------------------------
// Code source: how an account created through the API becomes confirmed (ACCEPTANCE_CODE_SOURCE)
// ---------------------------------------------------------------------------------------------------------

export interface CodeSource {
  readonly name: string;
  /** Confirms the pending account of `email` (fires the post-confirmation trigger). */
  confirm(email: string): Promise<void>;
}

/** D18 default: AdminConfirmSignUp with the maintainer-operator credentials; no mailbox read needed. */
export class AdminConfirmCodeSource implements CodeSource {
  public readonly name = 'admin-confirm';
  public constructor(private readonly rt: IdentityRuntime) {}

  public async confirm(email: string): Promise<void> {
    await this.rt.cognito.send(
      new AdminConfirmSignUpCommand({ UserPoolId: this.rt.userPoolId, Username: email }),
    );
    // AdminConfirmSignUp does not mark the email verified (the real code path does); mimic that.
    await this.rt.cognito.send(
      new AdminUpdateUserAttributesCommand({
        UserPoolId: this.rt.userPoolId,
        Username: email,
        UserAttributes: [{ Name: 'email_verified', Value: 'true' }],
      }),
    );
  }
}

/**
 * Manual source: the operator reads the code from the QA mailbox and writes it to ACCEPTANCE_CODE_FILE as
 * `{ "<email>": "<code>" }`. The suite polls the file for up to 10 minutes, then calls ConfirmSignUp (public API,
 * exercises the real code path). A lowercase compare of the keys is used.
 */
export class FileCodeSource implements CodeSource {
  public readonly name = 'file';
  public constructor(
    private readonly rt: IdentityRuntime,
    private readonly file: string,
    private readonly timeoutMs = 600_000,
  ) {}

  public async confirm(email: string): Promise<void> {
    const deadline = Date.now() + this.timeoutMs;
    for (;;) {
      try {
        const map = JSON.parse(await readFile(this.file, 'utf8')) as Record<string, string>;
        const code = Object.entries(map).find(
          ([k]) => k.toLowerCase() === email.toLowerCase(),
        )?.[1];
        if (code !== undefined && /^\d{6}$/.test(code)) {
          await this.rt.cognito.send(
            new ConfirmSignUpCommand({
              ClientId: this.rt.webClientId,
              Username: email,
              ConfirmationCode: code,
            }),
          );
          return;
        }
      } catch {
        // file not there yet or not valid JSON yet: keep polling
      }
      if (Date.now() > deadline)
        throw new Error(`No verification code supplied for ${email} in time.`);
      await sleep(5_000);
    }
  }
}

export function createCodeSource(env: IdentityAcceptanceEnv, rt: IdentityRuntime): CodeSource {
  return env.codeSource === 'file' && env.codeFile !== undefined
    ? new FileCodeSource(rt, env.codeFile)
    : new AdminConfirmCodeSource(rt);
}

// ---------------------------------------------------------------------------------------------------------
// SRP sign-in (amazon-cognito-identity-js, loaded lazily) and the other Cognito calls
// ---------------------------------------------------------------------------------------------------------

interface SrpSession {
  getAccessToken(): { getJwtToken(): string };
  getRefreshToken(): { getToken(): string };
}
interface SrpUser {
  authenticateUser(
    details: unknown,
    callbacks: {
      onSuccess(session: SrpSession): void;
      onFailure(err: { code?: string; name?: string; message?: string }): void;
      totpRequired?(): void;
      mfaRequired?(): void;
    },
  ): void;
  sendMFACode(
    code: string,
    callbacks: {
      onSuccess(session: SrpSession): void;
      onFailure(err: { code?: string; name?: string; message?: string }): void;
    },
    mfaType?: string,
  ): void;
}
interface SrpLib {
  CognitoUserPool: new (data: { UserPoolId: string; ClientId: string }) => unknown;
  CognitoUser: new (data: { Username: string; Pool: unknown }) => SrpUser;
  AuthenticationDetails: new (data: { Username: string; Password: string }) => unknown;
}

const SRP_MODULE = 'amazon-cognito-identity-js';
let srpLib: SrpLib | undefined;
async function loadSrp(): Promise<SrpLib> {
  if (srpLib === undefined) {
    // Variable specifier on purpose: the dependency is declared in tests/package.json (install pending).
    const mod = (await import(SRP_MODULE)) as { default?: SrpLib } & SrpLib;
    srpLib = mod.default ?? mod;
  }
  return srpLib;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}
export type SignInOutcome =
  | { kind: 'tokens'; tokens: Tokens }
  | { kind: 'totp'; complete(code: string): Promise<SignInOutcome> }
  | { kind: 'error'; code: string; message: string };

const toError = (e: { code?: string; name?: string; message?: string }): SignInOutcome => ({
  kind: 'error',
  code: e.code ?? e.name ?? 'Unknown',
  message: e.message ?? '',
});
const toTokens = (s: SrpSession): SignInOutcome => ({
  kind: 'tokens',
  tokens: {
    accessToken: s.getAccessToken().getJwtToken(),
    refreshToken: s.getRefreshToken().getToken(),
  },
});

/** SRP sign-in against the web client. Resolves with the outcome instead of throwing. */
export async function srpSignIn(
  rt: IdentityRuntime,
  email: string,
  password: string,
): Promise<SignInOutcome> {
  const lib = await loadSrp();
  const pool = new lib.CognitoUserPool({ UserPoolId: rt.userPoolId, ClientId: rt.webClientId });
  const user = new lib.CognitoUser({ Username: email, Pool: pool });
  const details = new lib.AuthenticationDetails({ Username: email, Password: password });
  return new Promise<SignInOutcome>((resolve) => {
    user.authenticateUser(details, {
      onSuccess: (s) => resolve(toTokens(s)),
      onFailure: (e) => resolve(toError(e)),
      totpRequired: () =>
        resolve({
          kind: 'totp',
          complete: (code) =>
            new Promise<SignInOutcome>((res) =>
              user.sendMFACode(
                code,
                { onSuccess: (s) => res(toTokens(s)), onFailure: (e) => res(toError(e)) },
                'SOFTWARE_TOKEN_MFA',
              ),
            ),
        }),
      mfaRequired: () =>
        resolve({ kind: 'error', code: 'UnexpectedMfaType', message: 'SMS MFA offered' }),
    });
  });
}

export function expectTokens(outcome: SignInOutcome): Tokens {
  if (outcome.kind !== 'tokens')
    throw new Error(`Expected tokens, got ${JSON.stringify(outcome.kind)}`);
  return outcome.tokens;
}

/** Direct Cognito SignUp on the public web client, bypassing the API (must be rejected, FR-003). */
export async function directCognitoSignUp(
  rt: IdentityRuntime,
  email: string,
  password: string,
): Promise<string> {
  try {
    await rt.cognito.send(
      new SignUpCommand({ ClientId: rt.webClientId, Username: email, Password: password }),
    );
    return 'ACCEPTED';
  } catch (e) {
    return (e as { name?: string }).name ?? 'Error';
  }
}

export async function refreshWorks(rt: IdentityRuntime, refreshToken: string): Promise<boolean> {
  try {
    await rt.cognito.send(
      new InitiateAuthCommand({
        ClientId: rt.webClientId,
        AuthFlow: 'REFRESH_TOKEN_AUTH',
        AuthParameters: { REFRESH_TOKEN: refreshToken },
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export async function adminAttributes(
  rt: IdentityRuntime,
  email: string,
): Promise<Record<string, string>> {
  const res = await rt.cognito.send(
    new AdminGetUserCommand({ UserPoolId: rt.userPoolId, Username: email }),
  );
  return Object.fromEntries((res.UserAttributes ?? []).map((a) => [a.Name ?? '', a.Value ?? '']));
}

// ---------------------------------------------------------------------------------------------------------
// TOTP (RFC 6238, SHA-1, 6 digits, 30 s) with node:crypto: no extra dependency for ~20 lines
// ---------------------------------------------------------------------------------------------------------

function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of input.replace(/=+$/, '').toUpperCase()) {
    bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

export function totp(secretBase32: string, atMs = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(atMs / 30_000)));
  const h = createHmac('sha1', base32Decode(secretBase32)).update(counter).digest();
  const offset = (h[h.length - 1] ?? 0) & 0x0f;
  const bin =
    (((h[offset] ?? 0) & 0x7f) << 24) |
    ((h[offset + 1] ?? 0) << 16) |
    ((h[offset + 2] ?? 0) << 8) |
    (h[offset + 3] ?? 0);
  return String(bin % 1_000_000).padStart(6, '0');
}

/** A valid code different from `previous` (Cognito refuses a replayed code): waits for the next window. */
export async function freshTotp(secret: string, previous?: string): Promise<string> {
  for (let i = 0; i < 70; i += 1) {
    const code = totp(secret);
    if (code !== previous) return code;
    await sleep(1_000);
  }
  throw new Error('No fresh TOTP window within 70 s');
}

// ---------------------------------------------------------------------------------------------------------
// Data checks and cleanup
// ---------------------------------------------------------------------------------------------------------

export async function userItems(
  rt: IdentityRuntime,
  sub: string,
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let key: Record<string, unknown> | undefined;
  do {
    const res = await rt.ddb.send(
      new QueryCommand({
        TableName: rt.tableName,
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': `USER#${sub}` },
        ConsistentRead: true,
        ...(key !== undefined && { ExclusiveStartKey: key }),
      }),
    );
    out.push(...((res.Items ?? []) as Record<string, unknown>[]));
    key = res.LastEvaluatedKey;
  } while (key !== undefined);
  return out;
}

/**
 * AdminDeleteUser plus every `USER#<sub>` item (PROFILE, CONSENT#, ACTIVITY, LOCKOUT). The hashed `SIGNUP#` and
 * unknown-user `LOCKOUT#` items need the email HMAC key, which the suite does not hold: they are removed by
 * the SIGNUP delete at confirmation and by their TTL (7 d / 24 h) respectively (gap noted in the task report).
 */
export async function cleanupUser(rt: IdentityRuntime, user: AcceptanceUser): Promise<void> {
  if (user.sub !== undefined) {
    for (const item of await userItems(rt, user.sub)) {
      await rt.ddb.send(
        new DeleteCommand({ TableName: rt.tableName, Key: { PK: item.PK, SK: item.SK } }),
      );
    }
  }
  try {
    await rt.cognito.send(
      new AdminDeleteUserCommand({ UserPoolId: rt.userPoolId, Username: user.email }),
    );
  } catch (e) {
    if ((e as { name?: string }).name !== 'UserNotFoundException') throw e;
  }
}

// ---------------------------------------------------------------------------------------------------------
// 5b additions (T084): token scope, refresh, audit lookup, API sign-up, consent-loss simulation
// ---------------------------------------------------------------------------------------------------------

/** Decoded (unverified) JWT payload: enough to read `scope`. */
export function jwtPayload(token: string): Record<string, unknown> {
  const part = token.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
}

export const tokenScopes = (token: string): string[] =>
  String((jwtPayload(token).scope as string | undefined) ?? '').split(' ');

/** Forced refresh on the web client: returns the new access token. */
export async function refreshAccessToken(
  rt: IdentityRuntime,
  refreshToken: string,
): Promise<string> {
  const res = await rt.cognito.send(
    new InitiateAuthCommand({
      ClientId: rt.webClientId,
      AuthFlow: 'REFRESH_TOKEN_AUTH',
      AuthParameters: { REFRESH_TOKEN: refreshToken },
    }),
  );
  const token = res.AuthenticationResult?.AccessToken;
  if (token === undefined) throw new Error('Refresh returned no access token');
  return token;
}

/** Error name of a Cognito self-service call (undefined when it unexpectedly succeeded). */
export async function cognitoErrorName(call: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await call();
    return undefined;
  } catch (e) {
    return (e as { name?: string }).name ?? 'Error';
  }
}

/** Audit actions of an actor (audit table, GSI1 by actor, consistent enough after a short poll). */
export async function auditActions(rt: IdentityRuntime, sub: string): Promise<string[]> {
  const res = await rt.ddb.send(
    new QueryCommand({
      TableName: rt.auditTableName,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': `ACTOR#${sub}` },
    }),
  );
  return (res.Items ?? []).map((i) => String(i.action));
}

/** Polls until `action` is in the actor's audit trail (audit writes are synchronous but the GSI is eventual). */
export async function waitForAudit(
  rt: IdentityRuntime,
  sub: string,
  action: string,
  ms = 30_000,
): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if ((await auditActions(rt, sub)).includes(action)) return true;
    if (Date.now() > deadline) return false;
    await sleep(2_000);
  }
}

/** Sign-up through the API (never Cognito directly) with the three consents; returns the 202 status. */
export async function apiSignUp(
  rt: IdentityRuntime,
  user: AcceptanceUser,
  locale = 'fr',
): Promise<number> {
  const res = await api(rt, 'POST', '/v1/auth/sign-up', {
    body: {
      email: user.email,
      password: user.password,
      acceptTerms: true,
      acceptPrivacy: true,
      ageConfirmed: true,
      locale,
      timeZone: 'Europe/Paris',
    },
  });
  return res.status;
}

/**
 * Simulates the "consents lost" state (CL-19): a confirmed account without PROFILE / CONSENT#. The SIGNUP# item is
 * keyed by the email HMAC, whose key the suite does not hold, so deleting it BEFORE confirmation is infeasible.
 * Closest equivalent: confirm normally (the trigger writes PROFILE + 3 CONSENT#, deletes SIGNUP#), then delete
 * every PROFILE / CONSENT# item of the user: same end state (confirmed Cognito user, no PROFILE).
 */
export async function dropProfileAndConsents(rt: IdentityRuntime, sub: string): Promise<number> {
  let n = 0;
  for (const item of await userItems(rt, sub)) {
    const sk = String(item.SK);
    if (sk === 'PROFILE' || sk.startsWith('CONSENT#')) {
      await rt.ddb.send(
        new DeleteCommand({ TableName: rt.tableName, Key: { PK: item.PK, SK: item.SK } }),
      );
      n += 1;
    }
  }
  return n;
}

/** Cognito `sub` of an account via AdminGetUser. */
export async function subOf(rt: IdentityRuntime, email: string): Promise<string> {
  return (await adminAttributes(rt, email)).sub ?? '';
}
