import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  type GetObjectCommandOutput,
  type PutObjectCommandInput,
} from '@aws-sdk/client-s3';
import { Metrics } from '@aws-lambda-powertools/metrics';
import { sdkStreamMixin } from '@smithy/util-stream';
import type { Context } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { createFakeFreshclam, cvd, type FakeFreshclam } from '../test/fake-freshclam.ts';
import { DefinitionsManifestSchema, type DefinitionsManifest } from './definitions.ts';
import {
  AvErrorCode,
  DefinitionsInvalidError,
  DefinitionsMissingError,
  FreshclamError,
} from './errors.ts';
import { AV_METRICS_SERVICE, AvMetric } from './metrics.ts';
import {
  DEFAULT_FRESHCLAM_TIMEOUT_MS,
  MIN_FRESHCLAM_TIMEOUT_MS,
  UPLOAD_MARGIN_MS,
  freshclamTimeoutMs,
  handler,
  optionsFromEnv,
  parseCvdHeader,
  parseEngineVersion,
  resetUpdaterCache,
  runProcess,
  updateDefinitions,
  type UpdaterOptions,
} from './update-handler.ts';

const BUCKET = 'truffe-pet-health-dev-av-definitions-000000000000';
const s3Mock = mockClient(S3Client);

const BUILT_27480 = Date.UTC(2026, 10, 28, 7, 0, 0);
const BUILT_27481 = Date.UTC(2026, 10, 28, 10, 0, 0);
const NOW = Date.UTC(2026, 10, 28, 13, 0, 0);

const MAIN = cvd({ version: 62, stime: Date.UTC(2021, 8, 16) / 1000, payload: 'main-v62' });
const BYTECODE = cvd({ version: 335, stime: Date.UTC(2024, 0, 1) / 1000, payload: 'bc-v335' });
const DAILY_27480 = cvd({ version: 27480, stime: BUILT_27480 / 1000, payload: 'daily-27480' });
const DAILY_27481 = cvd({ version: 27481, stime: BUILT_27481 / 1000, payload: 'daily-27481' });

const MANIFEST_27480: DefinitionsManifest = {
  version: '1.5.5',
  daily: 27480,
  builtAt: new Date(BUILT_27480).toISOString(),
  updatedAt: '2026-11-28T08:00:00.000Z',
};

type Bucket = Record<string, string>;

/** Puts recorded in order: key and body. */
let puts: { key: string; body: string }[];
let deletes: string[];
/** Order of every mutating call (`put:<key>` / `delete:<key>`). */
let writes: string[];
let fake: FakeFreshclam;
let dbDir: string;
let metrics: Metrics;
let addMetric: MockInstance<Metrics['addMetric']>;

function body(content: string): NonNullable<GetObjectCommandOutput['Body']> {
  return sdkStreamMixin(Readable.from([Buffer.from(content, 'latin1')]));
}

async function readBody(input: PutObjectCommandInput['Body']): Promise<string> {
  if (input instanceof Readable) {
    const chunks: Buffer[] = [];
    for await (const chunk of input) chunks.push(Buffer.from(chunk as Buffer));
    return Buffer.concat(chunks).toString('latin1');
  }
  return typeof input === 'string' ? input : '';
}

/** Serves `db/<name>` files and an optional manifest (`null` = absent, string = raw body). */
function serve(files: Bucket, manifest: DefinitionsManifest | string | null, pageSize = 100): void {
  const entries = Object.entries(files);
  s3Mock.on(ListObjectsV2Command).callsFake((input: { ContinuationToken?: string }) => {
    const start = Number(input.ContinuationToken ?? '0');
    const page = entries.slice(start, start + pageSize);
    const next = start + pageSize;
    return {
      Contents: page.map(([name, content]) => ({
        Key: `db/${name}`,
        ETag: `"${name}-${String(content.length)}"`,
      })),
      IsTruncated: next < entries.length,
      ...(next < entries.length ? { NextContinuationToken: String(next) } : {}),
    };
  });
  for (const [name, content] of entries) {
    s3Mock
      .on(GetObjectCommand, { Bucket: BUCKET, Key: `db/${name}` })
      .callsFake(() => ({ Body: body(content), $metadata: {} }));
  }
  if (manifest === null) {
    s3Mock
      .on(GetObjectCommand, { Bucket: BUCKET, Key: 'manifest.json' })
      .rejects(new NoSuchKey({ message: 'absent', $metadata: { httpStatusCode: 404 } }));
  } else {
    const raw = typeof manifest === 'string' ? manifest : JSON.stringify(manifest);
    s3Mock
      .on(GetObjectCommand, { Bucket: BUCKET, Key: 'manifest.json' })
      .callsFake(() => ({ Body: body(raw), ETag: '"manifest"', $metadata: {} }));
  }
}

function options(overrides: Partial<UpdaterOptions> = {}): UpdaterOptions {
  return {
    s3: new S3Client({ region: 'eu-west-1' }),
    bucket: BUCKET,
    dbDir,
    configFile: '/var/task/config/freshclam.conf',
    freshclam: fake.freshclam,
    timeoutMs: 20_000,
    metrics,
    now: () => NOW,
    ...overrides,
  };
}

function metricCalls(name: string): unknown[][] {
  return addMetric.mock.calls.filter((call) => call[0] === name);
}

function writtenManifest(): DefinitionsManifest {
  const put = puts.find((p) => p.key === 'manifest.json');
  if (put === undefined) throw new Error('manifest.json was not written');
  return DefinitionsManifestSchema.parse(JSON.parse(put.body));
}

const BASE: Bucket = { 'main.cvd': MAIN, 'daily.cld': DAILY_27480, 'bytecode.cvd': BYTECODE };

beforeAll(async () => {
  fake = await createFakeFreshclam();
});

afterAll(async () => {
  await fake.close();
});

beforeEach(async () => {
  s3Mock.reset();
  resetUpdaterCache();
  puts = [];
  deletes = [];
  writes = [];
  s3Mock.on(PutObjectCommand).callsFake(async (input: PutObjectCommandInput) => {
    const key = input.Key ?? '';
    puts.push({ key, body: await readBody(input.Body) });
    writes.push(`put:${key}`);
    return { ETag: `"put-${key}"` };
  });
  s3Mock.on(DeleteObjectCommand).callsFake((input: { Key?: string }) => {
    deletes.push(input.Key ?? '');
    writes.push(`delete:${input.Key ?? ''}`);
    return {};
  });
  dbDir = await mkdtemp(path.join(tmpdir(), 'truffe-updater-'));
  metrics = new Metrics({ namespace: 'Truffe/dev/AV', serviceName: AV_METRICS_SERVICE });
  addMetric = vi.spyOn(metrics, 'addMetric');
});

afterEach(async () => {
  await rm(dbDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('[PLT-05] [PFR-010] [NFR-012] definitions updater', () => {
  it('[PFR-010] uploads nothing and keeps the manifest when freshclam changed nothing', async () => {
    serve(BASE, MANIFEST_27480);
    await fake.set({ exitCode: 1, stdout: 'daily.cld database is up-to-date' });

    const result = await updateDefinitions(options());

    expect(puts).toEqual([]);
    expect(deletes).toEqual([]);
    expect(result.manifestWritten).toBe(false);
    expect(result.uploaded).toEqual([]);
    expect(result.freshclamExitCode).toBe(1);
    expect(result.manifest).toEqual({ ...MANIFEST_27480, updatedAt: MANIFEST_27480.updatedAt });
    expect((await readdir(dbDir)).sort()).toEqual(['bytecode.cvd', 'daily.cld', 'main.cvd']);
  });

  it('[PFR-010] CR-09: skips freshclam when the manifest is less than one hour old', async () => {
    const recent = { ...MANIFEST_27480, updatedAt: new Date(NOW - 30 * 60_000).toISOString() };
    serve(BASE, recent);
    await fake.set({ exitCode: 1 });

    const result = await updateDefinitions(options());

    expect(result.skipped).toBe('recent');
    expect(result.freshclamExitCode).toBeNull();
    expect(result.manifestWritten).toBe(false);
    expect(result.manifest).toEqual(recent);
    expect(puts).toEqual([]);
    expect(deletes).toEqual([]);
    expect(await readdir(dbDir).catch(() => [])).toEqual([]); // nothing downloaded, nothing run
    expect(metricCalls('DefinitionsAgeHours')).toHaveLength(1);
  });

  it('[PFR-010] CR-09: runs freshclam again once the manifest is older than the interval', async () => {
    const stale = { ...MANIFEST_27480, updatedAt: new Date(NOW - 61 * 60_000).toISOString() };
    serve(BASE, stale);
    await fake.set({ exitCode: 1 });
    const result = await updateDefinitions(options());
    expect(result.skipped).toBeUndefined();
    expect(result.freshclamExitCode).toBe(1);
  });

  it('[PFR-010] CR-09: never skips when a required database is missing from db/', async () => {
    const recent = { ...MANIFEST_27480, updatedAt: new Date(NOW - 60_000).toISOString() };
    serve({ 'daily.cld': DAILY_27480 }, recent);
    await fake.set({ exitCode: 1 });
    await expect(updateDefinitions(options())).rejects.toThrow();
  });

  it('[PFR-010] runs freshclam with the config file, the db directory and no shell', async () => {
    serve(BASE, MANIFEST_27480);
    await fake.set({ exitCode: 1 });

    await updateDefinitions(options());

    const calls = await fake.calls();
    expect(calls.at(-2)).toEqual([
      '--config-file=/var/task/config/freshclam.conf',
      `--datadir=${dbDir}`,
      '--stdout',
    ]);
    expect(calls.at(-1)).toEqual(['--version']);
  });

  it('[PFR-010] uploads the changed daily database, then writes manifest.json last', async () => {
    serve(BASE, MANIFEST_27480);
    await fake.set({ exitCode: 0, write: { 'daily.cld': DAILY_27481 } });

    const result = await updateDefinitions(options());

    expect(writes).toEqual(['put:db/daily.cld', 'put:manifest.json']);
    expect(puts[0]?.body).toBe(DAILY_27481);
    expect(result.uploaded).toEqual(['daily.cld']);
    expect(writtenManifest()).toEqual({
      version: '1.5.5',
      daily: 27481,
      builtAt: '2026-11-28T10:00:00.000Z',
      updatedAt: '2026-11-28T13:00:00.000Z',
    });
    const manifestPut = s3Mock
      .commandCalls(PutObjectCommand)
      .find((call) => call.args[0].input.Key === 'manifest.json');
    expect(manifestPut?.args[0].input.ContentType).toBe('application/json');
    expect(deletes).toEqual([]);
  });

  it('[PFR-010] [NFR-029] publishes DefinitionsAgeHours from the daily build time', async () => {
    serve(BASE, MANIFEST_27480);
    await fake.set({ exitCode: 0, write: { 'daily.cld': DAILY_27481 } });

    await updateDefinitions(options());

    expect(metricCalls(AvMetric.DEFINITIONS_AGE_HOURS)).toEqual([
      [AvMetric.DEFINITIONS_AGE_HOURS, 'None', 3],
    ]);
    expect(metricCalls(AvMetric.DEFINITIONS_UPDATE_ERRORS)).toEqual([]);
  });

  it('[PFR-010] deletes the superseded daily.cvd only after the manifest (cvd → cld)', async () => {
    serve({ 'main.cvd': MAIN, 'daily.cvd': DAILY_27480, 'bytecode.cvd': BYTECODE }, MANIFEST_27480);
    await fake.set({ exitCode: 0, write: { 'daily.cld': DAILY_27481 }, remove: ['daily.cvd'] });

    const result = await updateDefinitions(options());

    expect(writes).toEqual(['put:db/daily.cld', 'put:manifest.json', 'delete:db/daily.cvd']);
    expect(result.deleted).toEqual(['daily.cvd']);
  });

  it('[PFR-010] never deletes a database that has no replacement', async () => {
    serve(BASE, MANIFEST_27480);
    await fake.set({ exitCode: 0, remove: ['bytecode.cvd'] });

    const result = await updateDefinitions(options());

    expect(deletes).toEqual([]);
    expect(result.deleted).toEqual([]);
    expect(writes).toEqual(['put:manifest.json']);
  });

  it('[PFR-010] first run: uploads the full set downloaded by freshclam, then the manifest', async () => {
    serve({}, null);
    await fake.set({
      exitCode: 0,
      write: { 'main.cvd': MAIN, 'daily.cvd': DAILY_27480, 'bytecode.cvd': BYTECODE },
    });

    const result = await updateDefinitions(options());

    expect(writes).toEqual([
      'put:db/bytecode.cvd',
      'put:db/daily.cvd',
      'put:db/main.cvd',
      'put:manifest.json',
    ]);
    expect(result.manifest.daily).toBe(27480);
  });

  it('[PFR-010] rewrites an absent or invalid manifest even when no file changed', async () => {
    serve(BASE, '{"daily":"not-a-number"}');
    await fake.set({ exitCode: 1 });

    const result = await updateDefinitions(options());

    expect(writes).toEqual(['put:manifest.json']);
    expect(result.manifestWritten).toBe(true);
    expect(writtenManifest().daily).toBe(27480);
  });

  it('[PFR-010] rethrows unexpected manifest read errors without writing', async () => {
    serve(BASE, MANIFEST_27480);
    s3Mock
      .on(GetObjectCommand, { Bucket: BUCKET, Key: 'manifest.json' })
      .rejects(new Error('AccessDenied'));

    await expect(updateDefinitions(options())).rejects.toThrow('AccessDenied');
    expect(writes).toEqual([]);
  });

  it('[PFR-010] follows the db/ listing pages', async () => {
    serve(BASE, MANIFEST_27480, 1);
    await fake.set({ exitCode: 1 });

    await updateDefinitions(options());

    expect(s3Mock.commandCalls(ListObjectsV2Command)).toHaveLength(3);
    expect((await readdir(dbDir)).sort()).toEqual(['bytecode.cvd', 'daily.cld', 'main.cvd']);
  });

  it('[PFR-010] warm container: skips unchanged downloads and drops stale local files', async () => {
    serve(BASE, MANIFEST_27480);
    await fake.set({ exitCode: 1 });
    await updateDefinitions(options());
    const firstGets = s3Mock.commandCalls(GetObjectCommand).length;
    await writeFile(path.join(dbDir, 'old.cdiff'), 'stale');
    await writeFile(path.join(dbDir, 'daily.cld.part'), 'partial');

    await updateDefinitions(options());

    // Only manifest.json is fetched again.
    expect(s3Mock.commandCalls(GetObjectCommand).length - firstGets).toBe(1);
    expect((await readdir(dbDir)).sort()).toEqual(['bytecode.cvd', 'daily.cld', 'main.cvd']);
    expect(puts).toEqual([]);
  });

  it('[PFR-010] warm container: re-downloads a local file a failed run left modified', async () => {
    serve(BASE, MANIFEST_27480);
    await fake.set({ exitCode: 1 });
    await updateDefinitions(options());
    await writeFile(path.join(dbDir, 'daily.cld'), DAILY_27481, 'latin1');

    await updateDefinitions(options());

    expect(await readFile(path.join(dbDir, 'daily.cld'), 'latin1')).toBe(DAILY_27480);
    expect(puts).toEqual([]);
  });

  it('[PFR-010] [NFR-029] freshclam failure fails the run, reports an error and keeps the set', async () => {
    serve(BASE, MANIFEST_27480);
    await fake.set({
      exitCode: 52,
      stderr: "Can't connect to port 443 of host database.clamav.net",
    });

    const error: unknown = await updateDefinitions(options()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FreshclamError);
    expect((error as FreshclamError).code).toBe(AvErrorCode.FRESHCLAM_FAILED);
    expect((error as FreshclamError).exitCode).toBe(52);
    expect(writes).toEqual([]);
    expect(metricCalls(AvMetric.DEFINITIONS_UPDATE_ERRORS)).toEqual([
      [AvMetric.DEFINITIONS_UPDATE_ERRORS, 'Count', 1],
    ]);
    // The age of the last good set is still published (staleness alarm keeps working).
    expect(metricCalls(AvMetric.DEFINITIONS_AGE_HOURS)).toEqual([
      [AvMetric.DEFINITIONS_AGE_HOURS, 'None', 6],
    ]);
  });

  it('[PFR-010] freshclam timeout kills the process, fails the run and writes nothing', async () => {
    serve(BASE, MANIFEST_27480);
    await fake.set({ hang: true });

    const started = Date.now();
    const error: unknown = await updateDefinitions(options({ timeoutMs: 1_500 })).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(FreshclamError);
    expect((error as FreshclamError).code).toBe(AvErrorCode.FRESHCLAM_TIMEOUT);
    expect((error as FreshclamError).exitCode).toBeNull();
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(writes).toEqual([]);
    expect(metricCalls(AvMetric.DEFINITIONS_UPDATE_ERRORS)).toHaveLength(1);
  });

  it('[PFR-010] a freshclam binary that cannot start fails the run', async () => {
    serve({}, null);

    const error: unknown = await updateDefinitions(
      options({ freshclam: { command: path.join(dbDir, 'no-such-freshclam') } }),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FreshclamError);
    expect((error as FreshclamError).code).toBe(AvErrorCode.FRESHCLAM_FAILED);
    expect(writes).toEqual([]);
    // No previous set: no age datapoint (the alarm treats missing data as breaching).
    expect(metricCalls(AvMetric.DEFINITIONS_AGE_HOURS)).toEqual([]);
  });

  it('[PFR-010] fails without writing when main is missing after freshclam', async () => {
    serve({}, null);
    await fake.set({ exitCode: 0, write: { 'daily.cvd': DAILY_27480 } });

    await expect(updateDefinitions(options())).rejects.toBeInstanceOf(DefinitionsMissingError);
    expect(writes).toEqual([]);
  });

  it('[PFR-010] fails without writing when the daily header is corrupted', async () => {
    serve(BASE, MANIFEST_27480);
    await fake.set({ exitCode: 0, write: { 'daily.cld': 'garbage' } });

    await expect(updateDefinitions(options())).rejects.toBeInstanceOf(DefinitionsInvalidError);
    expect(writes).toEqual([]);
  });

  it('[PFR-010] fails without writing when freshclam --version fails', async () => {
    serve(BASE, MANIFEST_27480);
    await fake.set({ exitCode: 0, write: { 'daily.cld': DAILY_27481 }, versionExitCode: 2 });

    await expect(updateDefinitions(options())).rejects.toBeInstanceOf(FreshclamError);
    expect(writes).toEqual([]);
  });

  it('[PFR-010] picks the higher daily version when daily.cvd and daily.cld coexist', async () => {
    serve({ ...BASE, 'daily.cvd': DAILY_27481 }, MANIFEST_27480);
    await fake.set({ exitCode: 1 });

    const result = await updateDefinitions(options());

    expect(result.manifest.daily).toBe(27481);
    expect(writes).toEqual(['put:manifest.json']);
  });
});

describe('[PFR-010] CVD header and engine version parsing', () => {
  it('[PFR-010] reads the version and the stime build time', () => {
    expect(parseCvdHeader(DAILY_27480.slice(0, 512))).toEqual({
      version: 27480,
      builtAt: new Date(BUILT_27480),
    });
  });

  it('[PFR-010] falls back to the build-time text field when stime is unusable', () => {
    const header = cvd({ version: 27480, stime: 0, buildTime: '28 Nov 2026 07-23 -0500' });
    expect(parseCvdHeader(header.slice(0, 512)).builtAt.toISOString()).toBe(
      '2026-11-28T12:23:00.000Z',
    );
    const plus = cvd({ version: 1, stime: 0, buildTime: '1 Jan 2026 01-00 +0100' });
    expect(parseCvdHeader(plus.slice(0, 512)).builtAt.toISOString()).toBe(
      '2026-01-01T00:00:00.000Z',
    );
  });

  it('[PFR-010] rejects invalid headers', () => {
    expect(() => parseCvdHeader('garbage')).toThrow(DefinitionsInvalidError);
    expect(() => parseCvdHeader(cvd({ version: -1, stime: 1 }).slice(0, 512))).toThrow(
      'invalid database version',
    );
    expect(() =>
      parseCvdHeader(cvd({ version: 1, stime: 0, buildTime: 'yesterday' }).slice(0, 512)),
    ).toThrow('invalid build time');
    expect(() =>
      parseCvdHeader(
        cvd({ version: 1, stime: 0, buildTime: '1 Foo 2026 01-00 +0100' }).slice(0, 512),
      ),
    ).toThrow('invalid build time');
  });

  it('[PFR-010] parses the engine version of freshclam --version', () => {
    expect(parseEngineVersion('ClamAV 1.5.5/27480/Sat Nov 28 07:00:00 2026\n')).toBe('1.5.5');
    expect(parseEngineVersion('ClamAV 1.4.3\n')).toBe('1.4.3');
    expect(() => parseEngineVersion('unexpected')).toThrow(FreshclamError);
  });

  it('[PFR-010] runProcess captures the output of a successful process', async () => {
    const result = await runProcess(process.execPath, ['-e', 'process.stdout.write("ok")'], 10_000);
    expect(result).toEqual({ exitCode: 0, stdout: 'ok', stderr: '' });
  });
});

describe('[PFR-010] updater configuration and Lambda entry point', () => {
  const context = (remainingMs: number): Context =>
    ({
      awsRequestId: 'req-1',
      functionName: 'truffe-pet-health-dev-av-definitions-updater',
      getRemainingTimeInMillis: () => remainingMs,
    }) as unknown as Context;

  it('[PFR-010] caps the freshclam timeout by the remaining invocation time', () => {
    expect(freshclamTimeoutMs({})).toBe(DEFAULT_FRESHCLAM_TIMEOUT_MS);
    expect(freshclamTimeoutMs({ FRESHCLAM_TIMEOUT_MS: '60000' })).toBe(60_000);
    expect(freshclamTimeoutMs({ FRESHCLAM_TIMEOUT_MS: 'abc' })).toBe(DEFAULT_FRESHCLAM_TIMEOUT_MS);
    expect(freshclamTimeoutMs({}, context(300_000))).toBe(DEFAULT_FRESHCLAM_TIMEOUT_MS);
    expect(freshclamTimeoutMs({}, context(200_000))).toBe(200_000 - UPLOAD_MARGIN_MS);
    expect(freshclamTimeoutMs({}, context(20_000))).toBe(MIN_FRESHCLAM_TIMEOUT_MS);
  });

  it('[PFR-010] reads its options from the environment', () => {
    const opts = optionsFromEnv({ AV_DEFINITIONS_BUCKET: BUCKET });
    expect(opts).toMatchObject({
      bucket: BUCKET,
      dbDir: '/tmp/clamav',
      configFile: '/var/task/config/freshclam.conf',
      freshclam: { command: 'freshclam' },
      timeoutMs: DEFAULT_FRESHCLAM_TIMEOUT_MS,
    });
    expect(
      optionsFromEnv({
        AV_DEFINITIONS_BUCKET: BUCKET,
        CLAMAV_DB_DIR: '/x',
        FRESHCLAM_CONFIG_FILE: '/c.conf',
        FRESHCLAM_BIN: '/usr/bin/freshclam',
      }),
    ).toMatchObject({
      dbDir: '/x',
      configFile: '/c.conf',
      freshclam: { command: '/usr/bin/freshclam' },
    });
    expect(() => optionsFromEnv({})).toThrow('AV_DEFINITIONS_BUCKET is not set');
  });

  it('[PFR-010] [NFR-029] the handler fails the invocation on a freshclam error', async () => {
    serve({}, null);
    vi.stubEnv('AV_DEFINITIONS_BUCKET', BUCKET);
    vi.stubEnv('CLAMAV_DB_DIR', dbDir);
    vi.stubEnv('FRESHCLAM_BIN', path.join(dbDir, 'no-such-freshclam'));
    try {
      await expect(handler({}, context(300_000))).rejects.toBeInstanceOf(FreshclamError);
      await expect(handler({})).rejects.toBeInstanceOf(FreshclamError);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(writes).toEqual([]);
  });
});
