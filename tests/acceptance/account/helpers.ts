/**
 * Helpers of the 002 acceptance suites (account, privacy, back office) [T053] [T054].
 * Reuses the 001 harness (tests/acceptance/identity/helpers.ts: runtime, plus-addresses, SRP, TOTP, cleanup) and adds:
 * user bootstrap with DISC-1 acknowledgement, polling, the export zip reader, the account-jobs invoke and the purge
 * state machine lookup (AWS CLI, so no extra SDK dependency is declared). No address, password or key is hard-coded.
 *
 * Budget per full run (T061): account.acceptance (user A, 2 Cognito emails: sign-up + email change; the export
 * suite runs on the same user) + deletion.acceptance (user C, 2 Cognito emails: sign-up + re-sign-up) = 2 users,
 * 4 Cognito emails. The back office suite adds 2 users (staff + target) and 2 sign-up emails: run it separately.
 * Never run in CI. Maintainer credentials come from the AWS profile (AWS_PROFILE) of the operator policy.
 */
import { execFile } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';
import { promisify } from 'node:util';

import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { SessionResponseSchema } from '@truffe-pet-health/shared/api/me';

import {
  api,
  apiSignUp,
  expectTokens,
  randomPassword,
  plusAddress,
  sleep,
  srpSignIn,
  type AcceptanceUser,
  type CodeSource,
  type IdentityRuntime,
  type Tokens,
} from '../identity/helpers.ts';

export * from '../identity/helpers.ts';

const execFileAsync = promisify(execFile);

/** `dev` from `truffe-pet-health-dev-main`. */
export function envNameOf(rt: IdentityRuntime): string {
  return /^truffe-pet-health-(.+)-main$/.exec(rt.tableName)?.[1] ?? 'dev';
}

export const resourceNameOf = (rt: IdentityRuntime, name: string): string =>
  `truffe-pet-health-${envNameOf(rt)}-${name}`;

export interface SessionUser {
  readonly user: AcceptanceUser;
  tokens: Tokens;
}

/** Polls `probe` until it returns a value other than undefined; throws with `what` after `timeoutMs`. */
export async function pollUntil<T>(
  what: string,
  probe: () => Promise<T | undefined>,
  timeoutMs: number,
  intervalMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline)
      throw new Error(`Timed out after ${timeoutMs} ms waiting for: ${what}`);
    await sleep(intervalMs);
  }
}

/** Acknowledges every pending acceptance (DISC-1, terms, privacy) of the session; returns how many were pending. */
export async function acknowledgePending(rt: IdentityRuntime, token: string): Promise<number> {
  const session = SessionResponseSchema.parse(
    (await api(rt, 'GET', '/v1/me/session', { token })).body,
  );
  if (session.pendingAcceptances.length === 0) return 0;
  const res = await api(rt, 'POST', '/v1/me/acceptances', {
    token,
    body: { items: session.pendingAcceptances },
  });
  if (res.status !== 200) throw new Error(`Acknowledging pending documents failed: ${res.status}`);
  return session.pendingAcceptances.length;
}

/** Sign-up through the API, confirmation through the code source, first sign-in; fills `user.sub`. */
export async function createConfirmedUser(
  rt: IdentityRuntime,
  codes: CodeSource,
  emailBase: string,
  runId: string,
  tag: string,
): Promise<SessionUser> {
  const user: AcceptanceUser = {
    email: plusAddress(emailBase, runId, tag),
    password: randomPassword(),
  };
  const status = await apiSignUp(rt, user);
  if (status !== 202) throw new Error(`Sign-up of the "${tag}" user answered ${status}`);
  await codes.confirm(user.email);
  const tokens = expectTokens(await srpSignIn(rt, user.email, user.password));
  const session = await api(rt, 'GET', '/v1/me/session', { token: tokens.accessToken });
  user.sub = SessionResponseSchema.parse(session.body).sub;
  return { user, tokens };
}

/** Invokes the `account-jobs` Lambda synchronously (maintainer credentials, dev clock override via `asOf`). */
export async function invokeAccountJobs(
  rt: IdentityRuntime,
  payload: { phase?: string; asOf?: string },
): Promise<unknown> {
  const lambda = new LambdaClient({ region: rt.region });
  const res = await lambda.send(
    new InvokeCommand({
      FunctionName: resourceNameOf(rt, 'account-jobs'),
      Payload: Buffer.from(JSON.stringify(payload)),
    }),
  );
  if (res.FunctionError !== undefined) {
    throw new Error(`account-jobs failed: ${res.FunctionError}`);
  }
  const text = res.Payload === undefined ? '' : Buffer.from(res.Payload).toString('utf8');
  return text === '' ? undefined : JSON.parse(text);
}

async function awsCli(rt: IdentityRuntime, args: string[]): Promise<unknown> {
  const { stdout } = await execFileAsync(
    'aws',
    [...args, '--region', rt.region, '--output', 'json'],
    { maxBuffer: 10_000_000, shell: process.platform === 'win32' },
  );
  return JSON.parse(stdout);
}

/** Status of the newest `account-purge` execution whose name starts with `deletionId`, or of any since `since`. */
export async function purgeExecutionStatus(
  rt: IdentityRuntime,
  since: Date,
): Promise<{ name: string; status: string } | undefined> {
  const machines = (await awsCli(rt, ['stepfunctions', 'list-state-machines'])) as {
    stateMachines: { name: string; stateMachineArn: string }[];
  };
  const arn = machines.stateMachines.find(
    (m) => m.name === resourceNameOf(rt, 'account-purge'),
  )?.stateMachineArn;
  if (arn === undefined) throw new Error('State machine account-purge not found (deployed?).');
  const list = (await awsCli(rt, [
    'stepfunctions',
    'list-executions',
    '--state-machine-arn',
    arn,
    '--max-items',
    '20',
  ])) as { executions: { name: string; status: string; startDate: string | number }[] };
  // `startDate` is an ISO string or epoch seconds depending on the CLI version.
  const startedMs = (d: string | number): number =>
    typeof d === 'number' ? d * 1000 : Date.parse(d);
  const mine = list.executions.filter((e) => startedMs(e.startDate) >= since.getTime());
  return mine[0] === undefined ? undefined : { name: mine[0].name, status: mine[0].status };
}

// ---------------------------------------------------------------------------------------------------------
// Minimal zip reader (central directory; stored and deflate entries) for the export archive
// ---------------------------------------------------------------------------------------------------------

/** Entries of a zip file as `name -> bytes`. Throws on zip64 or unsupported compression. */
export function unzip(zip: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a zip file (no end of central directory)');
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n += 1) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error('Corrupt central directory');
    const method = zip.readUInt16LE(p + 10);
    const compressedSize = zip.readUInt32LE(p + 20);
    const nameLength = zip.readUInt16LE(p + 28);
    const extraLength = zip.readUInt16LE(p + 30);
    const commentLength = zip.readUInt16LE(p + 32);
    const localOffset = zip.readUInt32LE(p + 42);
    const name = zip.toString('utf8', p + 46, p + 46 + nameLength);
    const dataStart =
      localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
    const raw = zip.subarray(dataStart, dataStart + compressedSize);
    if (method !== 0 && method !== 8) throw new Error(`Unsupported zip method ${method}`);
    out.set(name, method === 0 ? Buffer.from(raw) : inflateRawSync(raw));
    p += 46 + nameLength + extraLength + commentLength;
  }
  return out;
}
