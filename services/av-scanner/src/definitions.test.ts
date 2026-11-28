import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  S3Client,
  type GetObjectCommandOutput,
} from '@aws-sdk/client-s3';
import { sdkStreamMixin } from '@smithy/util-stream';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DefinitionsStore,
  MANIFEST_CHECK_INTERVAL_MS,
  dbVersionOf,
  definitions,
  definitionsAgeHours,
  type DefinitionsManifest,
} from './definitions.ts';
import { DefinitionsMissingError } from './errors.ts';

const BUCKET = 'truffe-pet-health-dev-av-definitions-000000000000';
const s3Mock = mockClient(S3Client);

const MANIFEST: DefinitionsManifest = {
  version: '1.5.5',
  daily: 27480,
  builtAt: '2026-11-28T06:00:00Z',
  updatedAt: '2026-11-28T08:00:00Z',
};

function body(content: string): NonNullable<GetObjectCommandOutput['Body']> {
  return sdkStreamMixin(Readable.from([Buffer.from(content)]));
}

function getOutput(content: string, etag?: string): GetObjectCommandOutput {
  return { Body: body(content), ...(etag === undefined ? {} : { ETag: etag }), $metadata: {} };
}

/** Bucket fixture: manifest + `db/<name>` objects with their content and ETag. */
function serveBucket(
  manifest: unknown,
  manifestEtag: string,
  files: Record<string, { content: string; etag: string }>,
): void {
  s3Mock
    .on(GetObjectCommand, { Bucket: BUCKET, Key: 'manifest.json' })
    .callsFake(() => getOutput(JSON.stringify(manifest), manifestEtag));
  for (const [name, file] of Object.entries(files)) {
    s3Mock
      .on(GetObjectCommand, { Bucket: BUCKET, Key: `db/${name}` })
      .callsFake(() => getOutput(file.content, file.etag));
  }
  s3Mock.on(HeadObjectCommand, { Bucket: BUCKET, Key: 'manifest.json' }).resolves({
    ETag: manifestEtag,
  });
  s3Mock.on(ListObjectsV2Command).resolves({
    Contents: Object.entries(files).map(([name, file]) => ({ Key: `db/${name}`, ETag: file.etag })),
    IsTruncated: false,
  });
}

const BASE_FILES = {
  'main.cvd': { content: 'main-v1', etag: '"m1"' },
  'daily.cvd': { content: 'daily-v1', etag: '"d1"' },
  'bytecode.cvd': { content: 'bytecode-v1', etag: '"b1"' },
};

let dbDir: string;
let clock: number;

function store(): DefinitionsStore {
  return new DefinitionsStore({
    s3: new S3Client({ region: 'eu-west-1' }),
    bucket: BUCKET,
    dbDir,
    now: () => clock,
  });
}

function getKeys(): string[] {
  return s3Mock
    .commandCalls(GetObjectCommand)
    .map((call) => call.args[0].input.Key ?? '')
    .sort();
}

beforeEach(async () => {
  s3Mock.reset();
  dbDir = await mkdtemp(path.join(tmpdir(), 'truffe-clamav-'));
  clock = Date.parse('2026-11-28T10:00:00Z');
});

afterEach(async () => {
  await rm(dbDir, { recursive: true, force: true });
});

describe('[PLT-05] [PFR-010] definitions download at cold start', () => {
  it('[PFR-010] downloads manifest.json and the db/*.cvd|cld files to the db dir', async () => {
    serveBucket(MANIFEST, '"e1"', BASE_FILES);
    const defs = store();
    await expect(defs.ensure()).resolves.toEqual({ manifest: MANIFEST, changed: true });
    expect((await readdir(dbDir)).sort()).toEqual(['bytecode.cvd', 'daily.cvd', 'main.cvd']);
    expect(await readFile(path.join(dbDir, 'main.cvd'), 'utf8')).toBe('main-v1');
    expect(defs.current).toEqual(MANIFEST);
  });

  it('[PFR-010] pages through the listing and ignores .cdiff and nested keys', async () => {
    serveBucket(MANIFEST, '"e1"', BASE_FILES);
    s3Mock
      .on(ListObjectsV2Command)
      .resolvesOnce({
        Contents: [
          { Key: 'db/main.cvd', ETag: '"m1"' },
          { Key: 'db/daily-27481.cdiff', ETag: '"c1"' },
        ],
        IsTruncated: true,
        NextContinuationToken: 'page-2',
      })
      .resolvesOnce({
        Contents: [{ Key: 'db/daily.cvd', ETag: '"d1"' }, { Key: 'db/../evil.cvd' }, {}],
        IsTruncated: false,
      });
    await store().ensure();
    const listCalls = s3Mock.commandCalls(ListObjectsV2Command);
    expect(listCalls).toHaveLength(2);
    expect(listCalls[1]?.args[0].input.ContinuationToken).toBe('page-2');
    expect(getKeys()).toEqual(['db/daily.cvd', 'db/main.cvd', 'manifest.json']);
  });

  it('[PFR-009] throws DefinitionsMissingError when manifest.json is absent', async () => {
    s3Mock
      .on(GetObjectCommand)
      .rejects(new NoSuchKey({ message: 'The specified key does not exist.', $metadata: {} }));
    await expect(store().ensure()).rejects.toBeInstanceOf(DefinitionsMissingError);
  });

  it('[PFR-009] treats a 404 status as missing', async () => {
    s3Mock
      .on(GetObjectCommand)
      .rejects(Object.assign(new Error('nf'), { $metadata: { httpStatusCode: 404 } }));
    await expect(store().ensure()).rejects.toBeInstanceOf(DefinitionsMissingError);
  });

  it('[PFR-009] rethrows other S3 errors (message retried, not tagged)', async () => {
    s3Mock
      .on(GetObjectCommand)
      .rejects(Object.assign(new Error('denied'), { name: 'AccessDenied' }));
    const error: unknown = await store()
      .ensure()
      .catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(DefinitionsMissingError);
    expect((error as Error).name).toBe('AccessDenied');
  });

  it('[PFR-009] throws DefinitionsMissingError on an invalid manifest', async () => {
    serveBucket({ version: '1.5.5' }, '"e1"', BASE_FILES);
    await expect(store().ensure()).rejects.toThrow('manifest.json is invalid');
    s3Mock.reset();
    s3Mock.on(GetObjectCommand).callsFake(() => getOutput('{not json'));
    await expect(store().ensure()).rejects.toBeInstanceOf(DefinitionsMissingError);
    s3Mock.reset();
    s3Mock.on(GetObjectCommand).resolves({ $metadata: {} });
    await expect(store().ensure()).rejects.toBeInstanceOf(DefinitionsMissingError);
  });

  it('[PFR-009] throws DefinitionsMissingError when the daily database is absent', async () => {
    serveBucket(MANIFEST, '"e1"', { 'main.cvd': BASE_FILES['main.cvd'] });
    await expect(store().ensure()).rejects.toThrow('database daily is absent');
  });

  it('[PFR-010] removes the partial file when a download fails', async () => {
    serveBucket(MANIFEST, '"e1"', BASE_FILES);
    s3Mock.on(GetObjectCommand, { Bucket: BUCKET, Key: 'db/daily.cvd' }).callsFake(() => {
      const failing = new Readable({
        read(): void {
          this.destroy(new Error('connection reset'));
        },
      });
      return { Body: sdkStreamMixin(failing), $metadata: {} };
    });
    await expect(store().ensure()).rejects.toThrow('connection reset');
    expect((await readdir(dbDir)).filter((name) => name.endsWith('.part'))).toEqual([]);
  });

  it('[PFR-010] rejects a non-stream body', async () => {
    serveBucket(MANIFEST, '"e1"', BASE_FILES);
    s3Mock.on(GetObjectCommand, { Bucket: BUCKET, Key: 'db/main.cvd' }).resolves({ $metadata: {} });
    await expect(store().ensure()).rejects.toThrow('unexpected body type');
  });

  it('[PFR-010] runs one sync for concurrent calls', async () => {
    serveBucket(MANIFEST, '"e1"', BASE_FILES);
    const defs = store();
    const [first, second] = await Promise.all([defs.ensure(), defs.ensure()]);
    expect(first).toBe(second);
    expect(s3Mock.commandCalls(ListObjectsV2Command)).toHaveLength(1);
  });
});

describe('[PLT-05] [PFR-010] manifest re-check window (at most every 30 min)', () => {
  it('[PFR-010] makes no S3 call within 30 minutes', async () => {
    serveBucket(MANIFEST, '"e1"', BASE_FILES);
    const defs = store();
    await defs.ensure();
    s3Mock.resetHistory();
    clock += MANIFEST_CHECK_INTERVAL_MS - 1;
    await expect(defs.ensure()).resolves.toEqual({ manifest: MANIFEST, changed: false });
    expect(s3Mock.calls()).toHaveLength(0);
  });

  it('[PFR-010] only HEADs manifest.json after 30 minutes when the ETag is unchanged', async () => {
    serveBucket(MANIFEST, '"e1"', BASE_FILES);
    const defs = store();
    await defs.ensure();
    s3Mock.resetHistory();
    clock += MANIFEST_CHECK_INTERVAL_MS;
    await expect(defs.ensure()).resolves.toEqual({ manifest: MANIFEST, changed: false });
    expect(s3Mock.calls()).toHaveLength(1);
    expect(s3Mock.commandCalls(HeadObjectCommand)).toHaveLength(1);
    // The check time moved: the next call inside the new window is free.
    s3Mock.resetHistory();
    await defs.ensure();
    expect(s3Mock.calls()).toHaveLength(0);
  });

  it('[PFR-010] downloads only changed files and drops removed ones when the ETag changed', async () => {
    serveBucket(MANIFEST, '"e1"', BASE_FILES);
    const defs = store();
    await defs.ensure();
    await writeFile(path.join(dbDir, 'notes.txt'), 'kept');
    s3Mock.reset();
    const next = { ...MANIFEST, daily: 27481, builtAt: '2026-11-28T12:00:00Z' };
    serveBucket(next, '"e2"', {
      'main.cvd': BASE_FILES['main.cvd'],
      'daily.cld': { content: 'daily-v2', etag: '"d2"' },
      'bytecode.cvd': BASE_FILES['bytecode.cvd'],
    });
    clock += MANIFEST_CHECK_INTERVAL_MS + 1;
    await expect(defs.ensure()).resolves.toEqual({ manifest: next, changed: true });
    expect(getKeys()).toEqual(['db/daily.cld', 'manifest.json']);
    expect((await readdir(dbDir)).sort()).toEqual([
      'bytecode.cvd',
      'daily.cld',
      'main.cvd',
      'notes.txt',
    ]);
    expect(dbVersionOf(defs.current ?? MANIFEST)).toBe('daily-27481');
  });

  it('[PFR-010] keeps the last good set when the refresh fails', async () => {
    serveBucket(MANIFEST, '"e1"', BASE_FILES);
    const defs = store();
    await defs.ensure();
    s3Mock.reset();
    s3Mock.on(HeadObjectCommand).rejects(new Error('throttled'));
    clock += MANIFEST_CHECK_INTERVAL_MS;
    await expect(defs.ensure()).resolves.toEqual({ manifest: MANIFEST, changed: false });
    expect((await readdir(dbDir)).sort()).toEqual(['bytecode.cvd', 'daily.cvd', 'main.cvd']);
    // The failed check waits a full window before the next attempt.
    s3Mock.resetHistory();
    await defs.ensure();
    expect(s3Mock.calls()).toHaveLength(0);
  });

  it('[PFR-010] keeps the last good set when manifest.json disappears', async () => {
    serveBucket(MANIFEST, '"e1"', BASE_FILES);
    const defs = store();
    await defs.ensure();
    s3Mock.reset();
    s3Mock.on(HeadObjectCommand).resolves({ ETag: '"e3"' });
    s3Mock.on(GetObjectCommand).rejects(new NoSuchKey({ message: 'gone', $metadata: {} }));
    clock += MANIFEST_CHECK_INTERVAL_MS;
    await expect(defs.ensure()).resolves.toEqual({ manifest: MANIFEST, changed: false });
  });
});

describe('[PLT-05] [PFR-010] helpers', () => {
  it('[PFR-010] computes the age of the daily build in hours (never negative)', () => {
    expect(definitionsAgeHours(MANIFEST, Date.parse('2026-11-28T09:00:00Z'))).toBe(3);
    expect(definitionsAgeHours(MANIFEST, Date.parse('2026-11-27T00:00:00Z'))).toBe(0);
    expect(definitionsAgeHours(MANIFEST)).toBeGreaterThanOrEqual(0);
  });

  it('[PFR-009] formats the scan-db value', () => {
    expect(dbVersionOf(MANIFEST)).toBe('daily-27480');
  });

  it('[PFR-010] exposes a container-wide store reading /tmp/clamav by default', () => {
    expect(definitions).toBeInstanceOf(DefinitionsStore);
    expect(definitions.current).toBeUndefined();
  });
});
