/**
 * Helpers of the 006 acceptance suites (document vault, vet contacts) [T029].
 * Reuses the 005 harness (tests/acceptance/records/helpers.ts -> 004 -> 003 -> 001/002):
 *  - the ONE main user of the run (`startMain`, state file in `.tmp/`), so a full run signs up at most once;
 *  - the fixed pets "Rex" and "Mina" (`fixedPet`: found or created by name, NEVER deleted: no Step Functions execution);
 *  - the 005 `tracker` (records), plus a document tracker and a contact tracker defined here: everything an acceptance
 *    suite creates is deleted at the end of the suite (documents, contacts, records).
 * Real uploads go through the presigned POST of `POST /v1/documents/uploads`; the status is polled with
 * `GET /v1/documents?ids=` for at most 3 minutes per document (SC-006-002). Timings are written to
 * `.tmp/acceptance-006-timings.jsonl`.
 *
 * Fixtures are built in memory (sharp and pdf-lib are dependencies of services/api and are resolved from there, so the
 * tests workspace gets no new dependency). The infected file comes ONLY from `eicarBytes()` (tests/acceptance/pets/
 * helpers.ts): no test-malware string is written anywhere else. The password-protected PDF is the committed fixture.
 *
 * Extra environment variables (all optional):
 *   ACCEPTANCE_USER_B_TOKEN        access token of ANOTHER account (cross-account scenarios; skipped when absent)
 *   ACCEPTANCE_DOCUMENTS_BUCKET    documents bucket (else derived from the host of the presigned POST URL)
 *   ACCEPTANCE_P95_BUDGET_MS       p95 budget of SC-006-003 reads (default 400)
 *   RUN_SLOW=1                     enables the 5 min 10 s real-expiry step of US-043
 */
import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { crc32 } from 'node:zlib';

import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

import {
  api,
  bucketOf,
  ifMatch,
  idemKey,
  p95,
  pollUntil,
  sleep,
  subOf,
  token,
  type ApiResult,
  type ErrBody,
  type PetsSuite,
} from '../records/helpers.ts';

export * from '../records/helpers.ts';

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------------------------------------
// Constants and wire types (contract: specs/006-documents-vet-contacts/contracts/openapi.yaml)
// ---------------------------------------------------------------------------------------------------------

/** Poll of one document, `pending_upload` to `available` or `rejected` (SC-006-002: <= 3 min cold). */
export const DOC_POLL_TIMEOUT_MS = 180_000;
export const DOC_POLL_INTERVAL_MS = 3_000;
/** Route throttle of the upload request is rate 2 / burst 5: calls are spaced. */
export const UPLOAD_PACE_MS = 1_500;
export const MB = 1024 * 1024;
export const MAX_FILE_BYTES = 10 * MB;
export const READ_P95_BUDGET_MS = Number(process.env.ACCEPTANCE_P95_BUDGET_MS ?? '400');

export type DocStatus = 'pending_upload' | 'processing' | 'available' | 'rejected' | 'deleting';
export type DocType =
  | 'eu_passport'
  | 'vaccination_record'
  | 'prescription'
  | 'invoice'
  | 'lab_result'
  | 'insurance_certificate'
  | 'official_proof'
  | 'other';

export interface UploadFileInput {
  mime: string;
  sizeBytes: number;
  title: string;
  docType: DocType;
  docDate?: string;
  petIds: string[];
  notes?: string;
}

export interface UploadedDocBody {
  docId: string;
  status: DocStatus;
  upload?: { url: string; fields: Record<string, string>; expiresAt: string };
}

export interface UsageBody {
  usedBytes: number;
  quotaBytes: number;
}

export interface UploadResponseBody {
  documents: UploadedDocBody[];
  usage: UsageBody;
}

export interface DocItemBody {
  docId: string;
  title: string;
  docType: DocType;
  docDate?: string;
  petIds: string[];
  status: DocStatus;
  reason?: string;
  mime?: string;
  sizeBytes?: number;
  pages?: number;
  thumbUrl?: string;
  linkCount?: number;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface LinkedRecordBody {
  petId: string;
  recordId: string;
  category: string;
  date: string;
  title: string;
}

export interface DocViewBody extends DocItemBody {
  notes?: string;
  pageSizes?: number[][];
  linkedRecords: LinkedRecordBody[];
}

export interface ViewerBody {
  docId: string;
  kind: 'image' | 'pdf';
  pages: { n: number; url: string; width: number; height: number }[];
  expiresAt: string;
}

export interface DownloadBody {
  url: string;
  expiresAt: string;
  fileName: string;
  mime: string;
  sizeBytes: number;
}

export interface ContactBody {
  contactId: string;
  clinicName?: string;
  vetName?: string;
  phone?: string;
  phoneE164?: string;
  email?: string;
  emergency: boolean;
  primaryForPetIds: string[];
  version: number;
}

export interface ValidationIssue {
  path: (string | number)[] | string;
  code: string;
  params?: Record<string, unknown>;
}

export const issuesOf = (body: unknown): ValidationIssue[] =>
  (body as { details?: { issues?: ValidationIssue[] } }).details?.issues ?? [];

export const pathOf = (i: ValidationIssue): string =>
  Array.isArray(i.path) ? i.path.join('.') : i.path;

// ---------------------------------------------------------------------------------------------------------
// Fixtures (built in memory)
// ---------------------------------------------------------------------------------------------------------

type SharpLike = (input: {
  create: {
    width: number;
    height: number;
    channels: 3;
    background?: Record<string, number>;
    noise?: { type: 'gaussian'; mean: number; sigma: number };
  };
}) => {
  jpeg(): {
    withExif(exif: Record<string, Record<string, string>>): { toBuffer(): Promise<Buffer> };
    toBuffer(): Promise<Buffer>;
  };
};
interface PdfLibLike {
  PDFDocument: {
    create(): Promise<{
      addPage(): { drawText(text: string): void };
      save(): Promise<Uint8Array>;
    }>;
  };
}

const apiRequire = createRequire(new URL('../../../services/api/package.json', import.meta.url));

let imageSeed = 0;

/** A small valid JPEG, different on every call (distinct colour, no deduplication). `gps` adds EXIF GPS tags. */
export async function jpegBytes(gps = false): Promise<Buffer> {
  const sharp = apiRequire('sharp') as SharpLike;
  imageSeed += 1;
  const base = sharp({
    create: {
      width: 160,
      height: 120,
      channels: 3,
      background: {
        r: (40 + imageSeed * 53) % 256,
        g: (90 + imageSeed * 29) % 256,
        b: (140 + imageSeed * 71) % 256,
      },
    },
  }).jpeg();
  if (!gps) return base.toBuffer();
  return base
    .withExif({
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '48/1 51/1 24/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '2/1 21/1 7/1',
      },
    })
    .toBuffer();
}

/** A noisy JPEG of about 1 MB (SC-006-002 timing of "a 1 MB JPEG"). */
export async function noisyJpegBytes(): Promise<Buffer> {
  const sharp = apiRequire('sharp') as SharpLike;
  return sharp({
    create: {
      width: 1000,
      height: 700,
      channels: 3,
      noise: { type: 'gaussian', mean: 128, sigma: 70 },
    },
  })
    .jpeg()
    .toBuffer();
}

/** A PDF with `pages` pages of text (page text carries the label, so two PDFs never share bytes). */
export async function pdfBytes(pages: number, label = 'acceptance'): Promise<Buffer> {
  const { PDFDocument } = apiRequire('pdf-lib') as PdfLibLike;
  const doc = await PDFDocument.create();
  for (let i = 1; i <= pages; i += 1) doc.addPage().drawText(`${label} page ${i}`);
  return Buffer.from(await doc.save());
}

/** A real .docx-shaped zip (stored entries), to be declared as application/pdf. */
export function docxBytes(): Buffer {
  const entries: [string, string][] = [
    [
      '[Content_Types].xml',
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ],
    [
      'word/document.xml',
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>acceptance</w:t></w:r></w:p></w:body></w:document>',
    ],
  ];
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(text, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

/** The committed password-protected PDF (tests/fixtures/documents/password-protected.pdf). */
export const passwordProtectedPdf = (): Buffer =>
  readFileSync(
    fileURLToPath(new URL('../../fixtures/documents/password-protected.pdf', import.meta.url)),
  );

// ---------------------------------------------------------------------------------------------------------
// Timings (SC-006-002, SC-006-003)
// ---------------------------------------------------------------------------------------------------------

/** `<repo>/.tmp/acceptance-006-timings.jsonl`: one JSON line per timed call (`.tmp/` is git-ignored). */
export const TIMINGS_FILE_006 = fileURLToPath(
  new URL('../../../.tmp/acceptance-006-timings.jsonl', import.meta.url),
);

export function recordTiming006(
  kind: string,
  ms: number,
  extra: Record<string, unknown> = {},
): void {
  try {
    mkdirSync(dirname(TIMINGS_FILE_006), { recursive: true });
    appendFileSync(
      TIMINGS_FILE_006,
      `${JSON.stringify({ kind, ms: Math.round(ms), at: new Date().toISOString(), ...extra })}\n`,
      'utf8',
    );
  } catch {
    // timings are evidence, never a reason to fail a test
  }
}

/**
 * SC-006-003: `samples` calls after `warmups`, every timing recorded, p95 returned (the caller asserts the budget).
 * About 120 ms between samples keeps the run under the dev stage throttle (10 rps, burst 20); 40 samples make p95 the
 * 38th, so one cold sandbox cannot decide it; a single 429 is retried once and not recorded.
 */
export async function measureRead(
  route: string,
  call: () => Promise<ApiResult<unknown>>,
  samples = 40,
  warmups = 2,
): Promise<number> {
  for (let i = 0; i < warmups; i += 1) await call();
  const ms: number[] = [];
  for (let i = 0; i < samples; i += 1) {
    await new Promise((r) => setTimeout(r, 120)); // about 8 calls/s, under the dev stage throttle (10 rps / 20 burst)
    let res = await call();
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 1_000)); // one retry of a stage throttle, never recorded
      res = await call();
    }
    if (res.status !== 200) throw new Error(`${route} answered ${res.status} while timing`);
    ms.push(res.ms);
    recordTiming006(`SC-006-003 ${route}`, res.ms);
  }
  const value = p95(ms);
  console.info(`[T029] SC-006-003 ${route}: p95 ${Math.round(value)} ms over ${samples} calls`);
  return value;
}

// ---------------------------------------------------------------------------------------------------------
// Upload, poll, read
// ---------------------------------------------------------------------------------------------------------

export async function requestUploads(
  s: PetsSuite,
  files: UploadFileInput[],
  key = idemKey(s, 'doc'),
): Promise<ApiResult<UploadResponseBody & ErrBody>> {
  await sleep(UPLOAD_PACE_MS);
  const res = await api<UploadResponseBody & ErrBody>(s.rt, 'POST', '/v1/documents/uploads', {
    token: token(s),
    body: { files },
    headers: { 'idempotency-key': key },
  });
  recordTiming006('POST uploads', res.ms, { files: files.length, status: res.status });
  return res;
}

/** POSTs the bytes to the presigned form (fields first, file last). Returns the S3 status. */
export async function postToS3(
  upload: { url: string; fields: Record<string, string> },
  bytes: Buffer,
  mime: string,
): Promise<number> {
  const form = new FormData();
  for (const [k, v] of Object.entries(upload.fields)) form.append(k, v);
  form.append('file', new Blob([new Uint8Array(bytes)], { type: mime }), 'upload');
  const res = await fetch(upload.url, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  return res.status;
}

export const getDoc = (s: PetsSuite, docId: string): Promise<ApiResult<DocViewBody & ErrBody>> =>
  api<DocViewBody & ErrBody>(s.rt, 'GET', `/v1/documents/${docId}`, { token: token(s) });

export const getUsage = (s: PetsSuite): Promise<ApiResult<UsageBody>> =>
  api<UsageBody>(s.rt, 'GET', '/v1/documents/usage', { token: token(s) });

export async function listDocs(
  s: PetsSuite,
  query: Record<string, string | number> = {},
): Promise<ApiResult<{ items: DocItemBody[]; nextCursor?: string } & ErrBody>> {
  const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
  return api(s.rt, 'GET', `/v1/documents${qs === '' ? '' : `?${qs}`}`, { token: token(s) });
}

/** Polls `GET /v1/documents?ids=` (<= 3 min) until the document is `available` or `rejected`. */
export async function waitDocument(s: PetsSuite, docId: string): Promise<DocItemBody> {
  return pollUntil(
    `document ${docId} available or rejected`,
    async () => {
      const res = await listDocs(s, { ids: docId });
      if (res.status !== 200) throw new Error(`Document poll answered ${res.status}`);
      const item = res.body.items.find((d) => d.docId === docId);
      return item !== undefined && (item.status === 'available' || item.status === 'rejected')
        ? item
        : undefined;
    },
    DOC_POLL_TIMEOUT_MS,
    DOC_POLL_INTERVAL_MS,
  );
}

export interface FileSpec {
  bytes: Buffer;
  mime: string;
  title: string;
  docType?: DocType;
  docDate?: string;
  petIds?: string[];
  notes?: string;
}

export interface UploadedFile {
  docId: string;
  bucket: string;
  final: DocItemBody;
  /** From the S3 POST to the final status, in ms (SC-006-002). */
  ms: number;
}

/**
 * Real upload of one request (one or several files): request, S3 POST of every file, poll of every document
 * (<= 3 min each). Fails the setup when the request is not 201 or an S3 POST is refused.
 */
export async function uploadAndWaitAll(
  s: PetsSuite,
  specs: FileSpec[],
  tracker?: DocTracker,
): Promise<UploadedFile[]> {
  const res = await requestUploads(
    s,
    specs.map((f) => ({
      mime: f.mime,
      sizeBytes: f.bytes.length,
      title: f.title,
      docType: f.docType ?? 'other',
      ...(f.docDate !== undefined && { docDate: f.docDate }),
      petIds: f.petIds ?? [],
      ...(f.notes !== undefined && { notes: f.notes }),
    })),
  );
  if (res.status !== 201)
    throw new Error(`Upload request answered ${res.status}: ${JSON.stringify(res.body)}`);
  for (const d of res.body.documents) tracker?.track(d.docId);
  const started = Date.now();
  const out: UploadedFile[] = [];
  for (const [i, d] of res.body.documents.entries()) {
    const spec = specs[i];
    if (spec === undefined || d.upload === undefined)
      throw new Error('Upload response without form');
    const post = await postToS3(d.upload, spec.bytes, spec.mime);
    if (post >= 300) throw new Error(`S3 POST answered ${post}`);
    out.push({ docId: d.docId, bucket: bucketOf(d.upload.url), final: undefined as never, ms: 0 });
  }
  for (const f of out) {
    f.final = await waitDocument(s, f.docId);
    f.ms = Date.now() - started;
    recordTiming006('SC-006-002 upload-to-final', f.ms, {
      status: f.final.status,
      reason: f.final.reason ?? null,
      sizeBytes: f.final.sizeBytes ?? null,
    });
  }
  return out;
}

export async function uploadOne(
  s: PetsSuite,
  spec: FileSpec,
  tracker?: DocTracker,
): Promise<UploadedFile> {
  const [one] = await uploadAndWaitAll(s, [spec], tracker);
  if (one === undefined) throw new Error('no upload outcome');
  return one;
}

export const viewUrls = (s: PetsSuite, docId: string): Promise<ApiResult<ViewerBody & ErrBody>> =>
  api<ViewerBody & ErrBody>(s.rt, 'GET', `/v1/documents/${docId}/view`, { token: token(s) });

export const downloadUrl = (
  s: PetsSuite,
  docId: string,
): Promise<ApiResult<DownloadBody & ErrBody>> =>
  api<DownloadBody & ErrBody>(s.rt, 'GET', `/v1/documents/${docId}/download`, {
    token: token(s),
  });

export async function fetchBytes(url: string): Promise<{ status: number; bytes: Buffer }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
}

/** `X-Amz-Expires` of a presigned URL. */
export const expiresOf = (url: string): number =>
  Number(new URL(url).searchParams.get('X-Amz-Expires') ?? 'NaN');

export const linkPath = (petId: string, recordId: string, docId: string): string =>
  `/v1/pets/${petId}/records/${recordId}/documents/${docId}`;

export const linkDoc = (
  s: PetsSuite,
  petId: string,
  recordId: string,
  docId: string,
): Promise<ApiResult<ErrBody>> =>
  api(s.rt, 'PUT', linkPath(petId, recordId, docId), { token: token(s) });

export const unlinkDoc = (
  s: PetsSuite,
  petId: string,
  recordId: string,
  docId: string,
): Promise<ApiResult<ErrBody>> =>
  api(s.rt, 'DELETE', linkPath(petId, recordId, docId), { token: token(s) });

/** DELETE /v1/documents/{docId} with the current version (a 503 resumes: bounded retry). */
export async function deleteDoc(s: PetsSuite, docId: string): Promise<ApiResult<ErrBody>> {
  let last: ApiResult<ErrBody> = await api<ErrBody>(s.rt, 'GET', `/v1/documents/${docId}`, {
    token: token(s),
  });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const got = await getDoc(s, docId);
    if (got.status === 404) return got;
    const headers =
      got.status === 200 && got.body.status !== 'deleting' ? ifMatch(got.body.version) : {};
    last = await api<ErrBody>(s.rt, 'DELETE', `/v1/documents/${docId}`, {
      token: token(s),
      headers,
    });
    if (last.status !== 503) return last;
    await sleep(2_000);
  }
  return last;
}

// ---------------------------------------------------------------------------------------------------------
// Trackers: documents and contacts created by a suite are deleted at its end
// ---------------------------------------------------------------------------------------------------------

export interface DocTracker {
  track(docId: string): void;
  /** Deletes every tracked document (never throws). */
  cleanup(): Promise<void>;
}

export function docTracker(s: PetsSuite): DocTracker {
  const ids: string[] = [];
  return {
    track: (docId) => void ids.push(docId),
    async cleanup() {
      for (const id of [...ids].reverse()) {
        try {
          const res = await deleteDoc(s, id);
          if (![204, 404, 409].includes(res.status))
            console.error(`[T029] document cleanup answered ${res.status} (${id})`);
        } catch (e) {
          console.error(`[T029] document cleanup failed (${id}): ${(e as Error).message}`);
        }
      }
      ids.length = 0;
    },
  };
}

export const contactsPath = (contactId?: string): string =>
  `/v1/contacts${contactId === undefined ? '' : `/${contactId}`}`;

export async function createContact(
  s: PetsSuite,
  body: Record<string, unknown>,
): Promise<ApiResult<ContactBody & ErrBody>> {
  await sleep(1_200);
  return api<ContactBody & ErrBody>(s.rt, 'POST', contactsPath(), {
    token: token(s),
    body,
    headers: { 'idempotency-key': idemKey(s, 'ct') },
  });
}

export const getContact = (
  s: PetsSuite,
  contactId: string,
): Promise<ApiResult<ContactBody & ErrBody>> =>
  api<ContactBody & ErrBody>(s.rt, 'GET', contactsPath(contactId), { token: token(s) });

export async function deleteContact(s: PetsSuite, contactId: string): Promise<ApiResult<ErrBody>> {
  const got = await getContact(s, contactId);
  if (got.status === 404) return got;
  return api<ErrBody>(s.rt, 'DELETE', contactsPath(contactId), {
    token: token(s),
    headers: ifMatch(got.body.version),
  });
}

export const setPrimaryVet = (
  s: PetsSuite,
  petId: string,
  contactId: string | null,
): Promise<ApiResult<{ petId: string; primaryVetContactId?: string } & ErrBody>> =>
  api(s.rt, 'PUT', `/v1/pets/${petId}/primary-vet`, { token: token(s), body: { contactId } });

export interface ContactTracker {
  create(body: Record<string, unknown>): Promise<ApiResult<ContactBody & ErrBody>>;
  track(contactId: string): void;
  cleanup(): Promise<void>;
}

export function contactTracker(s: PetsSuite): ContactTracker {
  const ids: string[] = [];
  return {
    async create(body) {
      const res = await createContact(s, body);
      if ((res.status === 201 || res.status === 200) && typeof res.body.contactId === 'string')
        ids.push(res.body.contactId);
      return res;
    },
    track: (id) => void ids.push(id),
    async cleanup() {
      for (const id of [...ids].reverse()) {
        try {
          await deleteContact(s, id);
        } catch (e) {
          console.error(`[T029] contact cleanup failed (${id}): ${(e as Error).message}`);
        }
      }
      ids.length = 0;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------
// Operator-session helpers: COUNTERS (quota scenario) and S3 versions (EICAR clean-up)
// ---------------------------------------------------------------------------------------------------------

const counterKey = (s: PetsSuite): { PK: string; SK: string } => ({
  PK: `USER#${subOf(s)}`,
  SK: 'COUNTERS',
});

/** Current `COUNTERS.storageBytesUsed` of the main user (undefined when the attribute does not exist). */
export async function readStorageCounter(s: PetsSuite): Promise<number | undefined> {
  const res = await s.rt.ddb.send(
    new GetCommand({ TableName: s.rt.tableName, Key: counterKey(s), ConsistentRead: true }),
  );
  const v = (res.Item as { storageBytesUsed?: unknown } | undefined)?.storageBytesUsed;
  return typeof v === 'number' ? v : undefined;
}

/** Sets (number) or removes (undefined) `COUNTERS.storageBytesUsed` through the operator session. */
export async function writeStorageCounter(s: PetsSuite, value: number | undefined): Promise<void> {
  await s.rt.ddb.send(
    new UpdateCommand({
      TableName: s.rt.tableName,
      Key: counterKey(s),
      ...(value === undefined
        ? { UpdateExpression: 'REMOVE storageBytesUsed' }
        : {
            UpdateExpression:
              'SET storageBytesUsed = :v, entityType = if_not_exists(entityType, :t)',
            ExpressionAttributeValues: { ':v': value, ':t': 'COUNTERS' },
          }),
    }),
  );
}

/** Object versions (not delete markers) under an exact key or prefix, through the AWS CLI. */
export async function s3VersionsUnder(
  s: PetsSuite,
  bucket: string,
  prefix: string,
): Promise<string[]> {
  const { stdout } = await execFileAsync(
    'aws',
    [
      's3api',
      'list-object-versions',
      '--bucket',
      bucket,
      '--prefix',
      prefix,
      '--region',
      s.rt.region,
      '--output',
      'json',
    ],
    { maxBuffer: 10_000_000, shell: process.platform === 'win32' },
  );
  const parsed =
    stdout.trim() === '' ? {} : (JSON.parse(stdout) as { Versions?: { Key: string }[] });
  return (parsed.Versions ?? []).map((v) => v.Key);
}

/** Staging key of a document (shared model: `uploads/<sub>/docs/<docId>`). */
export const stagingKeyOf = (s: PetsSuite, docId: string): string =>
  `uploads/${subOf(s)}/docs/${docId}`;
