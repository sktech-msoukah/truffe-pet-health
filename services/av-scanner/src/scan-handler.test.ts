import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import {
  GetObjectCommand,
  GetObjectTaggingCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectTaggingCommand,
  S3Client,
  type GetObjectCommandOutput,
  type Tag,
} from '@aws-sdk/client-s3';
import { Metrics } from '@aws-lambda-powertools/metrics';
import { sdkStreamMixin } from '@smithy/util-stream';
import {
  AV_EVENT_SOURCE,
  SCAN_COMPLETED_DETAIL_TYPE,
  ScanCompletedDetailSchema,
  type ScanCompletedDetail,
} from '@truffe-pet-health/shared/events/scan-completed';
import type { SQSEvent, SQSRecord } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  type MockInstance,
} from 'vitest';
import {
  FAKE_CLAMD_PROCESS_SCRIPT,
  defaultReply,
  startFakeClamd,
  type FakeClamd,
  type FakeReply,
} from '../test/fake-clamd.ts';
import { ClamdClient } from './clamd-client.ts';
import { DefinitionsStore, type DefinitionsManifest } from './definitions.ts';
import { hashKey, logger } from './logger.ts';
import { AV_METRICS_SERVICE, AvMetric } from './metrics.ts';
import { AV_MAX_OBJECT_BYTES, SELFTEST_PREFIX } from '@truffe-pet-health/shared/events/av-metrics';
import {
  RELOAD_POLL_ATTEMPTS,
  createScanHandler,
  decodeS3Key,
  handler as defaultHandler,
  parseS3Message,
  type ScanHandlerDeps,
} from './scan-handler.ts';

const DOCS_BUCKET = 'truffe-pet-health-dev-documents-000000000000';
const PROD_DOCS_BUCKET = 'truffe-pet-health-prod-documents-000000000000';
const DEFS_BUCKET = 'truffe-pet-health-dev-av-definitions-000000000000';
const OWNER_SUB = '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0';
const KEY = `uploads/${OWNER_SUB}/my photo+1.jpg`;
/** S3 notification encoding of KEY (spaces as `+`, `+` as `%2B`). */
const ENCODED_KEY = `uploads/${OWNER_SUB}/my+photo%2B1.jpg`;
const VERSION_ID = 'v-3HL4kqtJlcpXroDTDmJ';
const REQUEST_ID = 'C3D13FE58DE4C810';
const NOW = Date.parse('2026-11-28T10:00:00.000Z');

const MANIFEST: DefinitionsManifest = {
  version: '1.5.5',
  daily: 27480,
  builtAt: '2026-11-28T06:00:00Z',
  updatedAt: '2026-11-28T08:00:00Z',
};

const s3Mock = mockClient(S3Client);
const ebMock = mockClient(EventBridgeClient);

function body(content: string): NonNullable<GetObjectCommandOutput['Body']> {
  return sdkStreamMixin(Readable.from([Buffer.from(content)]));
}

function serveDefinitions(present = true): void {
  if (!present) {
    s3Mock
      .on(GetObjectCommand, { Bucket: DEFS_BUCKET, Key: 'manifest.json' })
      .rejects(new NoSuchKey({ message: 'no such key', $metadata: {} }));
    return;
  }
  s3Mock
    .on(GetObjectCommand, { Bucket: DEFS_BUCKET, Key: 'manifest.json' })
    .callsFake(() => ({ Body: body(JSON.stringify(MANIFEST)), ETag: '"m"', $metadata: {} }));
  for (const name of ['main.cvd', 'daily.cvd']) {
    s3Mock
      .on(GetObjectCommand, { Bucket: DEFS_BUCKET, Key: `db/${name}` })
      .callsFake(() => ({ Body: body(name), ETag: `"${name}"`, $metadata: {} }));
  }
  s3Mock.on(HeadObjectCommand, { Bucket: DEFS_BUCKET }).resolves({ ETag: '"m"' });
  s3Mock.on(ListObjectsV2Command, { Bucket: DEFS_BUCKET }).resolves({
    Contents: [
      { Key: 'db/main.cvd', ETag: '"main.cvd"' },
      { Key: 'db/daily.cvd', ETag: '"daily.cvd"' },
    ],
    IsTruncated: false,
  });
}

function serveDocument(content: string, tags: Tag[] = []): void {
  s3Mock.on(GetObjectTaggingCommand, { Bucket: DOCS_BUCKET }).resolves({ TagSet: tags });
  s3Mock
    .on(GetObjectCommand, { Bucket: DOCS_BUCKET })
    .callsFake(() => ({ Body: body(content), $metadata: {} }));
  s3Mock.on(PutObjectTaggingCommand).resolves({});
}

function s3Notification(
  overrides: { bucket?: string; key?: string; eventName?: string; versionId?: string | null } = {},
): string {
  const versionId = overrides.versionId === undefined ? VERSION_ID : overrides.versionId;
  return JSON.stringify({
    Records: [
      {
        eventVersion: '2.1',
        eventSource: 'aws:s3',
        awsRegion: 'eu-west-1',
        eventTime: '2026-11-28T09:59:58.000Z',
        eventName: overrides.eventName ?? 'ObjectCreated:Post',
        userIdentity: { principalId: 'AWS:AROAEXAMPLE' },
        requestParameters: { sourceIPAddress: '203.0.113.10' },
        responseElements: { 'x-amz-request-id': REQUEST_ID, 'x-amz-id-2': 'id2' },
        s3: {
          s3SchemaVersion: '1.0',
          configurationId: 'av-scan',
          bucket: {
            name: overrides.bucket ?? DOCS_BUCKET,
            ownerIdentity: { principalId: 'A1' },
            arn: `arn:aws:s3:::${overrides.bucket ?? DOCS_BUCKET}`,
          },
          object: {
            key: overrides.key ?? ENCODED_KEY,
            size: 42,
            eTag: 'etag',
            ...(versionId === null ? {} : { versionId }),
            sequencer: '00',
          },
        },
      },
    ],
  });
}

function sqsEvent(...bodies: string[]): SQSEvent {
  return {
    Records: bodies.map((messageBody, index): SQSRecord => ({
      messageId: `msg-${String(index + 1)}`,
      receiptHandle: 'rh',
      body: messageBody,
      attributes: {
        ApproximateReceiveCount: '1',
        SentTimestamp: '0',
        SenderId: 'S3',
        ApproximateFirstReceiveTimestamp: '0',
      },
      messageAttributes: {},
      md5OfBody: 'md5',
      eventSource: 'aws:sqs',
      eventSourceARN: 'arn:aws:sqs:eu-west-1:000000000000:truffe-pet-health-dev-av-scan',
      awsRegion: 'eu-west-1',
    })),
  };
}

function putTagSets(): Tag[][] {
  return s3Mock
    .commandCalls(PutObjectTaggingCommand)
    .map((call) => call.args[0].input.Tagging?.TagSet ?? []);
}

function publishedDetails(): ScanCompletedDetail[] {
  return ebMock.commandCalls(PutEventsCommand).map((call) => {
    const entry = call.args[0].input.Entries?.[0];
    expect(entry?.Source).toBe(AV_EVENT_SOURCE);
    expect(entry?.DetailType).toBe(SCAN_COMPLETED_DETAIL_TYPE);
    return ScanCompletedDetailSchema.parse(JSON.parse(entry?.Detail ?? '{}'));
  });
}

function documentGets(): number {
  return s3Mock
    .commandCalls(GetObjectCommand)
    .filter((call) => call.args[0].input.Bucket === DOCS_BUCKET).length;
}

interface Harness {
  readonly deps: ScanHandlerDeps;
  readonly fake: FakeClamd;
  readonly client: ClamdClient;
  readonly start: MockInstance<ClamdClient['start']>;
  readonly single: { addDimension: Mock; addMetric: Mock };
  readonly addMetric: MockInstance<Metrics['addMetric']>;
  readonly publish: MockInstance<Metrics['publishStoredMetrics']>;
}

let fakes: FakeClamd[] = [];
let dbDir: string;

async function harness(
  options: { reply?: FakeReply; deps?: Partial<ScanHandlerDeps> } = {},
): Promise<Harness> {
  const fake = await startFakeClamd(options.reply === undefined ? {} : { reply: options.reply });
  fakes.push(fake);
  const client = new ClamdClient({
    socketPath: fake.socketPath,
    command: process.execPath,
    args: ['-e', FAKE_CLAMD_PROCESS_SCRIPT, fake.socketPath],
    chunkSize: 64 * 1024,
    timeoutMs: 2_000,
    startTimeoutMs: 5_000,
    pollIntervalMs: 20,
  });
  const start = vi.spyOn(client, 'start').mockResolvedValue();
  const metrics = new Metrics({ namespace: 'Truffe/dev/AV', serviceName: AV_METRICS_SERVICE });
  const single = { addDimension: vi.fn(), addMetric: vi.fn() };
  vi.spyOn(metrics, 'singleMetric').mockReturnValue(single as unknown as Metrics);
  const addMetric = vi.spyOn(metrics, 'addMetric');
  const publish = vi.spyOn(metrics, 'publishStoredMetrics').mockImplementation(() => metrics);
  const s3 = new S3Client({ region: 'eu-west-1' });
  const deps: ScanHandlerDeps = {
    clamd: client,
    definitions: new DefinitionsStore({ s3, bucket: DEFS_BUCKET, dbDir, now: () => NOW }),
    s3,
    eventBridge: new EventBridgeClient({ region: 'eu-west-1' }),
    metrics,
    env: () => 'dev',
    now: () => NOW,
    ...options.deps,
  };
  return { deps, fake, client, start, single, addMetric, publish };
}

function instreams(fake: FakeClamd): number {
  return fake.requests.filter((request) => request.command === 'INSTREAM').length;
}

beforeEach(async () => {
  s3Mock.reset();
  ebMock.reset();
  ebMock.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [{ EventId: 'evt-1' }] });
  dbDir = await mkdtemp(path.join(tmpdir(), 'truffe-av-scan-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(fakes.map((fake) => fake.close()));
  fakes = [];
  await rm(dbDir, { recursive: true, force: true });
});

describe('[PLT-05] [PFR-009] [NFR-012] scan handler: message parsing', () => {
  it('[PFR-009] ignores the s3:TestEvent sent when the notification is configured', async () => {
    const { deps, fake } = await harness();
    const testEvent = JSON.stringify({
      Service: 'Amazon S3',
      Event: 's3:TestEvent',
      Time: '2026-11-28T09:00:00.000Z',
      Bucket: DOCS_BUCKET,
      RequestId: 'R',
      HostId: 'H',
    });
    await expect(createScanHandler(deps)(sqsEvent(testEvent))).resolves.toEqual({
      batchItemFailures: [],
    });
    expect(s3Mock.calls()).toHaveLength(0);
    expect(ebMock.calls()).toHaveLength(0);
    expect(fake.requests).toHaveLength(0);
  });

  it('[PFR-009] decodes S3 notification keys', () => {
    expect(decodeS3Key(ENCODED_KEY)).toBe(KEY);
    expect(parseS3Message(s3Notification())).toHaveLength(1);
    expect(() => parseS3Message('not json')).toThrow(/invalid ScanCompleted detail/);
    expect(() => parseS3Message('{"Records":[]}')).toThrow(/Records/);
  });

  it('[PFR-009] reports a malformed message as a batch item failure (DLQ after retries)', async () => {
    const { deps } = await harness();
    const result = await createScanHandler(deps)(sqsEvent('{"foo":1}'));
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'msg-1' }]);
    expect(putTagSets()).toHaveLength(0);
  });

  it('[PFR-009] ignores events that are not ObjectCreated and keys outside uploads/ and vault/', async () => {
    serveDefinitions();
    const { deps, fake } = await harness();
    const result = await createScanHandler(deps)(
      sqsEvent(
        s3Notification({ eventName: 'ObjectRemoved:Delete' }),
        s3Notification({ key: 'exports/x.zip' }),
      ),
    );
    expect(result.batchItemFailures).toEqual([]);
    expect(s3Mock.calls()).toHaveLength(0);
    expect(instreams(fake)).toBe(0);
  });

  it('[PFR-012] fails, without tagging, an object of a bucket that is not of this env (CF-1)', async () => {
    serveDefinitions();
    serveDocument('hello');
    const { deps } = await harness();
    const result = await createScanHandler(deps)(
      sqsEvent(s3Notification({ bucket: PROD_DOCS_BUCKET })),
    );
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'msg-1' }]);
    expect(putTagSets()).toHaveLength(0);
    expect(ebMock.calls()).toHaveLength(0);
  });
});

describe('[PLT-05] [PFR-009] [NFR-012] scan handler: skip and definitions', () => {
  it('[PFR-009] skips an object that already carries scan-status (no rescan, no event)', async () => {
    serveDefinitions();
    serveDocument('hello', [{ Key: 'scan-status', Value: 'clean' }]);
    const { deps, fake } = await harness();
    const result = await createScanHandler(deps)(sqsEvent(s3Notification()));
    expect(result.batchItemFailures).toEqual([]);
    expect(s3Mock.commandCalls(GetObjectTaggingCommand)[0]?.args[0].input).toMatchObject({
      Bucket: DOCS_BUCKET,
      Key: KEY,
      VersionId: VERSION_ID,
    });
    expect(documentGets()).toBe(0);
    expect(putTagSets()).toHaveLength(0);
    expect(ebMock.calls()).toHaveLength(0);
    expect(instreams(fake)).toBe(0);
  });

  it('[PFR-009] [NFR-012] missing definitions: batch item failure, no tag, no event, no scan', async () => {
    serveDefinitions(false);
    serveDocument('hello');
    const { deps, fake, start } = await harness();
    const result = await createScanHandler(deps)(sqsEvent(s3Notification()));
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'msg-1' }]);
    expect(putTagSets()).toHaveLength(0);
    expect(ebMock.calls()).toHaveLength(0);
    expect(documentGets()).toBe(0);
    expect(instreams(fake)).toBe(0);
    expect(start).not.toHaveBeenCalled();
  });

  it('[PFR-010] reloads clamd when a warm container gets new definitions', async () => {
    serveDocument('hello');
    const { deps, client } = await harness({
      deps: {
        definitions: {
          ensure: vi.fn().mockResolvedValue({ manifest: MANIFEST, changed: true }),
        },
      },
    });
    const reload = vi.spyOn(client, 'reload');
    const scan = createScanHandler(deps);
    await scan(sqsEvent(s3Notification()));
    expect(reload).not.toHaveBeenCalled(); // the first start loads the files itself
    s3Mock.on(GetObjectTaggingCommand, { Bucket: DOCS_BUCKET }).resolves({ TagSet: [] });
    await scan(sqsEvent(s3Notification()));
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe('[PLT-05] [PFR-009] [PFR-012] [NFR-012] scan handler: results (data-model §2.1)', () => {
  it.each([
    {
      name: 'OK → clean',
      content: 'hello world',
      reply: undefined,
      status: 'clean',
      signature: undefined,
    },
    {
      name: 'FOUND → infected',
      // Never the real EICAR string in source (plan D13): the fake clamd flags any payload containing "EICAR".
      content: 'fake-EICAR-marker',
      reply: undefined,
      status: 'infected',
      signature: 'Eicar-Test-Signature',
    },
    {
      name: 'Heuristics.Limits.Exceeded → error',
      content: 'a very large archive',
      reply: ((request) =>
        request.command === 'INSTREAM'
          ? 'stream: Heuristics.Limits.Exceeded.MaxFileSize FOUND'
          : defaultReply(request)) satisfies FakeReply,
      status: 'error',
      signature: 'Heuristics.Limits.Exceeded.MaxFileSize',
    },
  ] as const)(
    '[PFR-009] [PFR-012] $name: tags the object version and publishes ScanCompleted with env and bucket',
    async ({ content, reply, status, signature }) => {
      serveDefinitions();
      serveDocument(content, [{ Key: 'origin', Value: 'web' }]);
      const { deps, fake } = await harness(reply === undefined ? {} : { reply });
      const result = await createScanHandler(deps)(sqsEvent(s3Notification()));

      expect(result.batchItemFailures).toEqual([]);
      const instream = fake.requests.find((request) => request.command === 'INSTREAM');
      expect(instream?.payload.toString('utf8')).toBe(content);
      expect(
        s3Mock.commandCalls(GetObjectCommand, { Bucket: DOCS_BUCKET })[0]?.args[0].input,
      ).toMatchObject({ Key: KEY, VersionId: VERSION_ID });

      const put = s3Mock.commandCalls(PutObjectTaggingCommand)[0]?.args[0].input;
      expect(put).toMatchObject({ Bucket: DOCS_BUCKET, Key: KEY, VersionId: VERSION_ID });
      expect(put?.Tagging?.TagSet).toEqual([
        { Key: 'origin', Value: 'web' },
        { Key: 'scan-status', Value: status },
        { Key: 'scan-engine', Value: 'clamav-1.5.5' },
        { Key: 'scan-db', Value: 'daily-27480' },
      ]);

      const [detail, ...others] = publishedDetails();
      expect(others).toHaveLength(0);
      expect(detail).toEqual({
        env: 'dev',
        bucket: DOCS_BUCKET,
        key: KEY,
        versionId: VERSION_ID,
        status,
        ...(signature === undefined ? {} : { signature }),
        engine: 'clamav-1.5.5',
        dbVersion: 'daily-27480',
        scannedAt: '2026-11-28T10:00:00.000Z',
      });
    },
  );

  it('[PFR-009] falls back to the manifest daily version and omits a missing versionId', async () => {
    serveDefinitions();
    serveDocument('hello');
    const reply: FakeReply = (request) =>
      request.command === 'VERSION' ? 'ClamAV 1.5.5' : defaultReply(request);
    const { deps } = await harness({ reply });
    await createScanHandler(deps)(sqsEvent(s3Notification({ versionId: null })));
    const [detail] = publishedDetails();
    expect(detail?.dbVersion).toBe('daily-27480');
    expect(detail).not.toHaveProperty('versionId');
    expect(s3Mock.commandCalls(PutObjectTaggingCommand)[0]?.args[0].input).not.toHaveProperty(
      'VersionId',
    );
  });

  it('[PFR-009] [NFR-012] a clamd ERROR leaves no tag, publishes nothing and reports a failure', async () => {
    serveDefinitions();
    serveDocument('hello');
    const reply: FakeReply = (request) =>
      request.command === 'INSTREAM'
        ? 'INSTREAM size limit exceeded. ERROR'
        : defaultReply(request);
    const { deps, single } = await harness({ reply });
    const result = await createScanHandler(deps)(sqsEvent(s3Notification()));
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'msg-1' }]);
    expect(putTagSets()).toHaveLength(0);
    expect(ebMock.calls()).toHaveLength(0);
    expect(single.addMetric).not.toHaveBeenCalled();
  });

  it('[PFR-009] reports only the failed message of a batch', async () => {
    serveDefinitions();
    serveDocument('hello');
    const { deps } = await harness();
    const result = await createScanHandler(deps)(sqsEvent('garbage', s3Notification()));
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'msg-1' }]);
    expect(publishedDetails()).toHaveLength(1);
  });

  it('[PFR-012] a failed PutEvents reports the message as failed', async () => {
    serveDefinitions();
    serveDocument('hello');
    ebMock
      .on(PutEventsCommand)
      .resolves({ FailedEntryCount: 1, Entries: [{ ErrorCode: 'InternalFailure' }] });
    const { deps } = await harness();
    const result = await createScanHandler(deps)(sqsEvent(s3Notification()));
    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'msg-1' }]);
  });
});

describe('[PLT-05] [PFR-009] [NFR-029] scan handler: logs and metrics', () => {
  it('[NFR-029] logs only the key hash, with the S3 request id as correlation id', async () => {
    serveDefinitions();
    serveDocument('fake-EICAR-marker');
    const { deps } = await harness();
    const calls: unknown[][] = [];
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        calls.push(args);
      });
    }
    const correlation = vi.spyOn(logger, 'setCorrelationId');
    const addContext = vi.spyOn(logger, 'addContext').mockImplementation(() => undefined);
    await createScanHandler(deps)(
      sqsEvent(s3Notification(), s3Notification({ bucket: PROD_DOCS_BUCKET })),
      { awsRequestId: 'lambda-req' } as never,
    );

    const logged = JSON.stringify(calls);
    expect(calls.length).toBeGreaterThan(0);
    expect(logged).not.toContain(OWNER_SUB);
    expect(logged).not.toContain('my photo');
    expect(logged).not.toContain(VERSION_ID);
    expect(logged).toContain(hashKey(KEY));
    expect(correlation).toHaveBeenCalledWith(REQUEST_ID);
    expect(addContext).toHaveBeenCalledOnce();
  });

  it('[PFR-009] [NFR-029] records ScanResult{status}, ScanDurationMs, DefinitionsAgeHours and flushes', async () => {
    serveDefinitions();
    serveDocument('hello');
    const { deps, single, addMetric, publish } = await harness();
    await createScanHandler(deps)(sqsEvent(s3Notification()));
    expect(single.addDimension).toHaveBeenCalledWith('status', 'clean');
    expect(single.addMetric).toHaveBeenCalledWith(AvMetric.SCAN_RESULT, 'Count', 1);
    expect(addMetric).toHaveBeenCalledWith(AvMetric.SCAN_DURATION_MS, 'Milliseconds', 0);
    expect(addMetric).toHaveBeenCalledWith(AvMetric.DEFINITIONS_AGE_HOURS, 'None', 4);
    expect(publish).toHaveBeenCalledOnce();
  });

  it('[PFR-009] flushes metrics even when nothing was scanned', async () => {
    const { deps, publish } = await harness();
    await createScanHandler(deps)(sqsEvent('garbage'));
    expect(publish).toHaveBeenCalledOnce();
    expect(defaultHandler).toBeTypeOf('function');
  });
});

describe('[PLT-05] [PFR-009] [PFR-019] scan handler: review fixes (CR-02, CR-03, CR-04, CR-18)', () => {
  it('[PFR-009] CR-03: an object above the clamd size limit is tagged error without a scan or a retry', async () => {
    serveDefinitions();
    serveDocument('x');
    const stream = body('x') as Readable;
    const destroy = vi.spyOn(stream, 'destroy');
    s3Mock
      .on(GetObjectCommand, { Bucket: DOCS_BUCKET })
      .callsFake(() => ({ Body: stream, ContentLength: AV_MAX_OBJECT_BYTES + 1, $metadata: {} }));
    const { deps, fake } = await harness();
    const result = await createScanHandler(deps)(sqsEvent(s3Notification()));

    expect(result.batchItemFailures).toEqual([]);
    expect(instreams(fake)).toBe(0);
    expect(putTagSets()[0]).toContainEqual({ Key: 'scan-status', Value: 'error' });
    const raw = ebMock.commandCalls(PutEventsCommand)[0]?.args[0].input.Entries?.[0]?.Detail;
    const detail = ScanCompletedDetailSchema.parse(JSON.parse(raw ?? '{}'));
    expect(detail).toMatchObject({
      status: 'error',
      signature: 'Heuristics.Limits.ExceededObjectSize',
    });
    expect(destroy).toHaveBeenCalled();
  });

  it('[PFR-009] CR-03: an object at the limit is still scanned', async () => {
    serveDefinitions();
    serveDocument('x');
    s3Mock
      .on(GetObjectCommand, { Bucket: DOCS_BUCKET })
      .callsFake(() => ({ Body: body('x'), ContentLength: AV_MAX_OBJECT_BYTES, $metadata: {} }));
    const { deps, fake } = await harness();
    await createScanHandler(deps)(sqsEvent(s3Notification()));
    expect(instreams(fake)).toBe(1);
    expect(putTagSets()[0]).toContainEqual({ Key: 'scan-status', Value: 'clean' });
  });

  it('[PFR-009] CR-02: the S3 body is destroyed when clamd fails', async () => {
    serveDefinitions();
    serveDocument('x');
    const stream = body('hello') as Readable;
    const destroy = vi.spyOn(stream, 'destroy');
    s3Mock
      .on(GetObjectCommand, { Bucket: DOCS_BUCKET })
      .callsFake(() => ({ Body: stream, $metadata: {} }));
    const reply: FakeReply = (request) =>
      request.command === 'INSTREAM'
        ? 'INSTREAM size limit exceeded. ERROR'
        : defaultReply(request);
    const { deps } = await harness({ reply });
    const result = await createScanHandler(deps)(sqsEvent(s3Notification()));
    expect(result.batchItemFailures).toHaveLength(1);
    expect(destroy).toHaveBeenCalled();
  });

  it('[PFR-019] CR-04: self-test objects are counted as SelftestScanResult, never as ScanResult', async () => {
    serveDefinitions();
    serveDocument('fake-EICAR-marker');
    const { deps, single } = await harness();
    const key = `${SELFTEST_PREFIX}run-1/infected.txt`;
    await createScanHandler(deps)(sqsEvent(s3Notification({ key })));
    expect(single.addDimension).toHaveBeenCalledWith('status', 'infected');
    expect(single.addMetric).toHaveBeenCalledWith(AvMetric.SELFTEST_SCAN_RESULT, 'Count', 1);
    expect(single.addMetric).not.toHaveBeenCalledWith(AvMetric.SCAN_RESULT, 'Count', 1);
    // The self-test own checks still see the tag and the event.
    expect(putTagSets()[0]).toContainEqual({ Key: 'scan-status', Value: 'infected' });
    expect(publishedDetails()[0]).toMatchObject({ status: 'infected' });
  });

  it('[PFR-009] R-17: an encrypted verdict is tagged infected and published, but records no metric', async () => {
    serveDefinitions();
    serveDocument('a protected pdf');
    const reply: FakeReply = (request) =>
      request.command === 'INSTREAM'
        ? 'stream: Heuristics.Encrypted.PDF FOUND'
        : defaultReply(request);
    const { deps, single } = await harness({ reply });
    await createScanHandler(deps)(sqsEvent(s3Notification()));
    expect(putTagSets()[0]).toContainEqual({ Key: 'scan-status', Value: 'infected' });
    expect(publishedDetails()[0]).toMatchObject({
      status: 'infected',
      signature: 'Heuristics.Encrypted.PDF',
    });
    expect(single.addMetric).not.toHaveBeenCalledWith(AvMetric.SCAN_RESULT, 'Count', 1);
    expect(single.addMetric).not.toHaveBeenCalledWith(AvMetric.SELFTEST_SCAN_RESULT, 'Count', 1);
  });

  it('[PFR-019] CR-04: real uploads keep the ScanResult metric', async () => {
    serveDefinitions();
    serveDocument('fake-EICAR-marker');
    const { deps, single } = await harness();
    await createScanHandler(deps)(sqsEvent(s3Notification()));
    expect(single.addMetric).toHaveBeenCalledWith(AvMetric.SCAN_RESULT, 'Count', 1);
    expect(single.addMetric).not.toHaveBeenCalledWith(AvMetric.SELFTEST_SCAN_RESULT, 'Count', 1);
  });

  it('[PFR-010] CR-18: after a RELOAD, VERSION is polled until it names the new database', async () => {
    serveDocument('hello');
    let versions = 0;
    const reply: FakeReply = (request) => {
      if (request.command !== 'VERSION') return defaultReply(request);
      versions += 1;
      // 2nd scan: the old database is still reported twice after RELOAD, then the new one.
      return versions >= 2 && versions <= 3
        ? 'ClamAV 1.5.5/27479/Thu Nov 27 09:00:00 2026'
        : 'ClamAV 1.5.5/27480/Thu Nov 27 09:00:00 2026';
    };
    const sleep = vi.fn().mockResolvedValue(undefined);
    const { deps } = await harness({
      reply,
      deps: {
        sleep,
        definitions: {
          ensure: vi.fn().mockResolvedValue({ manifest: MANIFEST, changed: true }),
        },
      },
    });
    const scan = createScanHandler(deps);
    await scan(sqsEvent(s3Notification()));
    expect(sleep).not.toHaveBeenCalled();
    s3Mock.on(GetObjectTaggingCommand, { Bucket: DOCS_BUCKET }).resolves({ TagSet: [] });
    await scan(sqsEvent(s3Notification()));
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(putTagSets()[1]).toContainEqual({ Key: 'scan-db', Value: 'daily-27480' });
  });

  it('[PFR-010] CR-18: the poll is bounded, logs a warning and tags the version clamd reports', async () => {
    serveDocument('hello');
    const reply: FakeReply = (request) =>
      request.command === 'VERSION'
        ? 'ClamAV 1.5.5/27001/Thu Nov 27 09:00:00 2026'
        : defaultReply(request);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const { deps } = await harness({
      reply,
      deps: {
        sleep,
        definitions: {
          ensure: vi.fn().mockResolvedValue({ manifest: MANIFEST, changed: true }),
        },
      },
    });
    const scan = createScanHandler(deps);
    await scan(sqsEvent(s3Notification()));
    s3Mock.on(GetObjectTaggingCommand, { Bucket: DOCS_BUCKET }).resolves({ TagSet: [] });
    await scan(sqsEvent(s3Notification()));
    expect(sleep.mock.calls.length).toBeGreaterThan(0);
    expect(sleep.mock.calls.length).toBeLessThanOrEqual(60);
    expect(sleep).toHaveBeenCalledTimes(RELOAD_POLL_ATTEMPTS);
    // N-03: the tag names the database clamd really loaded, not the manifest one.
    expect(putTagSets()[1]).toContainEqual({ Key: 'scan-db', Value: 'daily-27001' });
    expect(putTagSets()[1]).not.toContainEqual({ Key: 'scan-db', Value: 'daily-27480' });
    expect(warn).toHaveBeenCalledWith(
      'AV scan: clamd still reports another database after RELOAD',
      {
        expectedDbVersion: 'daily-27480',
        clamdDbVersion: 'daily-27001',
        attempts: RELOAD_POLL_ATTEMPTS,
      },
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(OWNER_SUB);
  });
});
