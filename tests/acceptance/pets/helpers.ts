/**
 * Helpers of the 003 acceptance suites (pets, passport, deletion, weights) [T037].
 * Reuses the 001/002 harness (tests/acceptance/account/helpers.ts) and adds: one reused acceptance user per suite
 * (the sign-up rate limit is 10 per hour per IP), pet creation and cleanup, the real presigned photo upload with a
 * bounded poll, S3 checks through the AWS CLI (no extra SDK dependency) and EXIF/GPS detection in the stored files.
 * Every pet created by a suite is deleted in its afterAll (deletion API, purge is asynchronous), then the user.
 * Bounds: photo poll <= 180 s, purge poll <= 15 min. Never run in CI; needs the maintainer AWS profile.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { QueryCommand } from '@aws-sdk/lib-dynamodb';

import {
  api,
  cleanupUser,
  createCodeSource,
  createConfirmedUser,
  acknowledgePending,
  newRunId,
  pollUntil,
  resolveRuntime,
  sleep,
  type ApiResult,
  type IdentityRuntime,
  type SessionUser,
} from '../account/helpers.ts';
import { loadIdentityAcceptanceEnv } from '../../support/env.ts';
import { PreferencesSchema, type PreferencesUpdate } from '@truffe-pet-health/shared/api/account';

export * from '../account/helpers.ts';

const execFileAsync = promisify(execFile);

export const PHOTO_POLL_TIMEOUT_MS = 180_000;
export const PURGE_TIMEOUT_MS = 15 * 60_000;
/** Dev table: 8 WCU provisioned, so creations are paced (one per 2 s at most). */
export const CREATE_PACE_MS = 2_000;
/** NFR-001: p95 of an ordinary read or write through the API. */
export const LATENCY_BUDGET_MS = 1_500;

export interface PetsSuite {
  readonly rt: IdentityRuntime;
  readonly user: SessionUser;
  readonly emailBase: string;
  readonly runId: string;
  /** Ids of every pet created through `createPet`, deleted by `cleanupSuite`. */
  readonly petIds: string[];
}

/** Sets the time zone and home country of the suite user (the French category depends on `homeCountry`). */
export async function setPreferences(
  s: PetsSuite,
  patch: { timeZone?: string; homeCountry?: string },
): Promise<void> {
  const got = await api(s.rt, 'GET', '/v1/me/preferences', { token: token(s) });
  const current = PreferencesSchema.parse(got.body);
  const { version, pendingEmailChange: _pending, ...rest } = current;
  const update = { ...rest, ...patch } as PreferencesUpdate;
  const put = await api(s.rt, 'PUT', '/v1/me/preferences', {
    token: token(s),
    body: update,
    headers: ifMatch(version),
  });
  if (put.status !== 200) throw new Error(`Preferences update answered ${put.status}`);
}

/** Resolves the runtime, creates ONE confirmed user (DISC-1 acknowledged) and returns the suite context. */
export async function startSuite(tag: string): Promise<PetsSuite> {
  const env = loadIdentityAcceptanceEnv();
  const rt = await resolveRuntime(env);
  const runId = newRunId();
  const user = await createConfirmedUser(rt, createCodeSource(env, rt), env.emailBase, runId, tag);
  await acknowledgePending(rt, user.tokens.accessToken);
  return { rt, user, emailBase: env.emailBase, runId, petIds: [] };
}

export const token = (s: PetsSuite): string => s.user.tokens.accessToken;

let keyCounter = 0;
/** Unique Idempotency-Key matching ^[A-Za-z0-9_-]{8,64}$. */
export const idemKey = (s: PetsSuite, label = 'k'): string =>
  `acc-${s.runId}-${label}-${Date.now().toString(36)}-${(keyCounter += 1)}`;

export interface PetBody {
  readonly pet: { petId: string; name: string; version: number; status: string } & Record<
    string,
    unknown
  >;
  readonly identification?: Record<string, unknown>;
  readonly passport?: Record<string, unknown>;
  readonly photo?: PhotoBody;
  readonly derived: { frenchCategoryApplicable: boolean; readOnly: boolean } & Record<
    string,
    unknown
  >;
  readonly warnings: { code: string; pets?: { petId: string; name: string }[] }[];
}

export interface PhotoBody {
  readonly photoId: string;
  readonly rev: number;
  readonly thumbUrl: string;
  readonly displayUrl: string;
  readonly sourceUrl?: string;
}

export interface ErrBody {
  readonly code?: string;
  readonly details?: Record<string, unknown> & {
    issues?: { path: string | string[]; code: string }[];
  };
}

/** Issues with `path` normalised to the contract form (see `issuePath`). */
export function normIssues(
  issues: { path: string | string[]; code: string }[] | undefined,
): { path: string; code: string }[] {
  return (issues ?? []).map((i) => ({ path: issuePath(i), code: i.code }));
}

/** Issue path as the contract names it (`name`): the API sends `['body','name']`, the first segment is the request part. */
export function issuePath(i: { path: string | string[] }): string {
  if (typeof i.path === 'string') return i.path;
  const [head, ...rest] = i.path;
  return head !== undefined && ['body', 'query', 'path', 'header'].includes(head)
    ? rest.join('.')
    : i.path.join('.');
}

export const ifMatch = (version: number): Record<string, string> => ({
  'if-match': `"v${version}"`,
});

/** Creates a pet (201 expected) and registers it for cleanup. */
export async function createPet(
  s: PetsSuite,
  body: Record<string, unknown>,
  key = idemKey(s),
): Promise<ApiResult<PetBody>> {
  const res = await api<PetBody>(s.rt, 'POST', '/v1/pets', {
    token: token(s),
    body,
    headers: { 'idempotency-key': key },
  });
  if (res.status === 201 || res.status === 200) s.petIds.push(res.body.pet.petId);
  return res;
}

/** Paced creation of `count` dogs named `<prefix>N` (<= 1 create per 2 s on the 8 WCU dev table). */
export async function createManyPets(
  s: PetsSuite,
  count: number,
  prefix: string,
): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const res = await createPet(s, { name: `${prefix}${i + 1}`, species: 'dog' });
    if (res.status !== 201)
      throw new Error(`Paced create ${i + 1}/${count} answered ${res.status}`);
    ids.push(res.body.pet.petId);
    await sleep(CREATE_PACE_MS);
  }
  return ids;
}

export const getPet = (s: PetsSuite, petId: string): Promise<ApiResult<PetBody>> =>
  api<PetBody>(s.rt, 'GET', `/v1/pets/${petId}`, { token: token(s) });

export async function setStatus(
  s: PetsSuite,
  petId: string,
  status: 'active' | 'deceased' | 'rehomed',
): Promise<ApiResult<PetBody & ErrBody>> {
  const current = await getPet(s, petId);
  return api(s.rt, 'POST', `/v1/pets/${petId}/status`, {
    token: token(s),
    body: { status },
    headers: ifMatch(current.body.pet.version),
  });
}

export const deletePet = (
  s: PetsSuite,
  petId: string,
  confirmName: string,
): Promise<ApiResult<ErrBody>> =>
  api(s.rt, 'POST', `/v1/pets/${petId}/deletion`, { token: token(s), body: { confirmName } });

/** Items of the pet partition (consistent read). */
export async function petItems(rt: IdentityRuntime, petId: string): Promise<unknown[]> {
  const out: unknown[] = [];
  let key: Record<string, unknown> | undefined;
  do {
    const res = await rt.ddb.send(
      new QueryCommand({
        TableName: rt.tableName,
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': `PET#${petId}` },
        ConsistentRead: true,
        ...(key !== undefined && { ExclusiveStartKey: key }),
      }),
    );
    out.push(...(res.Items ?? []));
    key = res.LastEvaluatedKey;
  } while (key !== undefined);
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// S3 through the AWS CLI
// ---------------------------------------------------------------------------------------------------------

async function awsJson(rt: IdentityRuntime, args: string[]): Promise<unknown> {
  const { stdout } = await execFileAsync(
    'aws',
    [...args, '--region', rt.region, '--output', 'json'],
    { maxBuffer: 10_000_000, shell: process.platform === 'win32' },
  );
  return stdout.trim() === '' ? undefined : JSON.parse(stdout);
}

/** Documents bucket: ACCEPTANCE_DOCUMENTS_BUCKET, else the host of the presigned POST URL (virtual-hosted style). */
export function bucketOf(uploadUrl: string): string {
  const fromEnv = process.env.ACCEPTANCE_DOCUMENTS_BUCKET?.trim();
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  const host = new URL(uploadUrl).hostname;
  const m = /^(.+?)\.s3[.-]/.exec(host);
  if (m?.[1] === undefined)
    throw new Error('Cannot derive the bucket: set ACCEPTANCE_DOCUMENTS_BUCKET');
  return m[1];
}

/** Every key and version under a prefix (staging and rendition checks, purge verification). */
export async function s3KeysUnder(
  rt: IdentityRuntime,
  bucket: string,
  prefix: string,
): Promise<string[]> {
  const res = (await awsJson(rt, [
    's3api',
    'list-object-versions',
    '--bucket',
    bucket,
    '--prefix',
    prefix,
  ])) as { Versions?: { Key: string }[]; DeleteMarkers?: { Key: string }[] } | undefined;
  return [...(res?.Versions ?? []), ...(res?.DeleteMarkers ?? [])].map((o) => o.Key);
}

/** Current objects only under a prefix (no noncurrent versions or delete markers of a versioned bucket). */
export async function currentKeysUnder(
  rt: IdentityRuntime,
  bucket: string,
  prefix: string,
): Promise<string[]> {
  const res = (await awsJson(rt, [
    's3api',
    'list-objects-v2',
    '--bucket',
    bucket,
    '--prefix',
    prefix,
  ])) as { Contents?: { Key: string }[] } | undefined;
  return (res?.Contents ?? []).map((o) => o.Key);
}

// ---------------------------------------------------------------------------------------------------------
// Photo upload
// ---------------------------------------------------------------------------------------------------------

export interface UploadOutcome {
  readonly photoId: string;
  readonly bucket: string;
  readonly status: string;
  readonly reason?: string;
  readonly photo?: PhotoBody;
}

/** Requests a slot, POSTs the bytes (presigned POST fields first, file last), returns the slot. */
export async function uploadBytes(
  s: PetsSuite,
  petId: string,
  bytes: Buffer,
  contentType: string,
  declaredSize = bytes.length,
): Promise<{ photoId: string; bucket: string; postStatus: number }> {
  const slot = await api<{
    photoId: string;
    upload: { url: string; fields: Record<string, string> };
  }>(s.rt, 'POST', `/v1/pets/${petId}/photo/uploads`, {
    token: token(s),
    body: { contentType, sizeBytes: declaredSize },
  });
  if (slot.status !== 201) throw new Error(`Upload slot answered ${slot.status}`);
  const form = new FormData();
  for (const [k, v] of Object.entries(slot.body.upload.fields)) form.append(k, v);
  form.append('file', new Blob([new Uint8Array(bytes)], { type: contentType }), 'upload');
  const post = await fetch(slot.body.upload.url, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  return {
    photoId: slot.body.photoId,
    bucket: bucketOf(slot.body.upload.url),
    postStatus: post.status,
  };
}

/** Polls the upload status every 3 s for at most 180 s until `ready` or `rejected`. */
export async function waitForPhoto(
  s: PetsSuite,
  petId: string,
  photoId: string,
  bucket: string,
): Promise<UploadOutcome> {
  const final = await pollUntil(
    `photo ${photoId} ready or rejected`,
    async () => {
      const res = await api<{ status: string; reason?: string; photo?: PhotoBody }>(
        s.rt,
        'GET',
        `/v1/pets/${petId}/photo/uploads/${photoId}`,
        { token: token(s) },
      );
      if (res.status !== 200) throw new Error(`Upload status answered ${res.status}`);
      return res.body.status === 'ready' || res.body.status === 'rejected' ? res.body : undefined;
    },
    PHOTO_POLL_TIMEOUT_MS,
    3_000,
  );
  return {
    photoId,
    bucket,
    status: final.status,
    ...(final.reason !== undefined && { reason: final.reason }),
    ...(final.photo !== undefined && { photo: final.photo }),
  };
}

export async function uploadAndWait(
  s: PetsSuite,
  petId: string,
  bytes: Buffer,
  contentType: string,
): Promise<UploadOutcome> {
  const up = await uploadBytes(s, petId, bytes, contentType);
  if (up.postStatus >= 300) throw new Error(`S3 POST answered ${up.postStatus}`);
  return waitForPhoto(s, petId, up.photoId, up.bucket);
}

/** True when the file carries EXIF, XMP or GPS markers (WebP RIFF chunks, plus any raw JPEG/TIFF markers). */
export function hasMetadata(file: Buffer): boolean {
  const text = file.toString('latin1');
  return /EXIF|XMP |Exif\0\0|GPSLatitude|http:\/\/ns\.adobe\.com\/xap/.test(text);
}

export async function download(url: string): Promise<Buffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (res.status !== 200) throw new Error(`Rendition download answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** The EICAR test string, assembled at runtime so that no test-malware string is committed. */
export function eicarBytes(): Buffer {
  // Split so that neither the signature head nor the core name appears in the repository (eicar-repo-scan).
  const head = ['X5O!P%@AP', '[4', String.fromCharCode(92), 'PZX54(P^)7CC)7}$'].join('');
  const core = ['EICAR', 'STANDARD', 'ANTIVIRUS', 'TEST', 'FILE'].join('-');
  const parts = [head, core, '!$H+H*'];
  return Buffer.from(parts.join(''), 'latin1');
}

// ---------------------------------------------------------------------------------------------------------
// Purge and cleanup
// ---------------------------------------------------------------------------------------------------------

/** Waits (<= 15 min) until the pet partition is empty and no object remains under the pet photo prefixes. */
export async function waitForPurge(
  s: PetsSuite,
  petId: string,
  bucket: string | undefined,
): Promise<void> {
  await pollUntil(
    `pet ${petId} purged (no item, no object)`,
    async () => {
      if ((await petItems(s.rt, petId)).length > 0) return undefined;
      if (bucket !== undefined) {
        const sub = s.user.user.sub ?? '';
        const left = [
          ...(await s3KeysUnder(s.rt, bucket, `photos/${sub}/${petId}/`)),
          ...(await s3KeysUnder(s.rt, bucket, `uploads/${sub}/photos/${petId}/`)),
        ];
        if (left.length > 0) return undefined;
      }
      return true;
    },
    PURGE_TIMEOUT_MS,
    15_000,
  );
}

/** Deletes every pet the suite created (by name lookup), then the user. Never throws. */
export async function cleanupSuite(s: PetsSuite | undefined): Promise<void> {
  if (s === undefined) return;
  for (const petId of s.petIds) {
    try {
      const got = await getPet(s, petId);
      if (got.status === 200) await deletePet(s, petId, got.body.pet.name);
    } catch (e) {
      console.error(`[T037] pet cleanup failed (${petId}): ${(e as Error).message}`);
    }
  }
  await cleanupUser(s.rt, { ...s.user.user }).catch((e: unknown) =>
    console.error(`[T037] user cleanup failed for run ${s.runId}: ${(e as Error).message}`),
  );
}
