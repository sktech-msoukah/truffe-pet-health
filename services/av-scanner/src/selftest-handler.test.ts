// Unit tests of the dev AV self-test [PLT-05] [PFR-011] [NFR-012] (plan D13).
// The real EICAR string is never written here nor on disk: runs use an injected fake payload, and
// the assembly function is checked only against the SHA-256 of the expected value.
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  GetObjectTaggingCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  PutObjectTaggingCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { sdkStreamMixin } from '@smithy/util-stream';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildEicarTestString,
  cleanPayload,
  errorLabel,
  handler,
  newRunId,
  POLL_TIMEOUT_MS,
  runSelfTest,
  SELFTEST_PREFIX,
  type SelfTestOptions,
  type SelfTestReport,
} from './selftest-handler.ts';

/** SHA-256 of the standard 68-byte EICAR test string (public, from eicar.org). */
const EICAR_SHA256 = '275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f';

const s3Mock = mockClient(S3Client);
const DOCS = 'truffe-pet-health-dev-documents-000000000000';
const DEFS = 'truffe-pet-health-dev-av-definitions-000000000000';
const RUN_ID = 'run-1';
const PREFIX = `${SELFTEST_PREFIX}${RUN_ID}/`;
const INFECTED_KEY = `${PREFIX}eicar.txt`;
const CLEAN_KEY = `${PREFIX}clean.txt`;
const FAKE_PAYLOAD = 'FAKE-INFECTED-PAYLOAD-FOR-UNIT-TESTS';

function awsError(name: string, httpStatusCode: number): Error {
  return Object.assign(new Error(name), { name, $metadata: { httpStatusCode } });
}
const denied = (): Error => awsError('AccessDenied', 403);

function body(text: string): ReturnType<typeof sdkStreamMixin> {
  return sdkStreamMixin(Readable.from([Buffer.from(text, 'utf8')]));
}

function tags(status: string): { TagSet: { Key: string; Value: string }[] } {
  return {
    TagSet: [
      { Key: 'scan-status', Value: status },
      { Key: 'scan-engine', Value: 'clamav-1.4.3' },
      { Key: 'scan-db', Value: 'daily-27480' },
    ],
  };
}

/** Happy-path mocks: definitions present, scanner tags both objects, gate behaves as specified. */
function mockHappyPath(): void {
  s3Mock.on(HeadObjectCommand).resolves({});
  s3Mock.on(PutObjectCommand, { Key: INFECTED_KEY }).resolves({ VersionId: 'vi-1' });
  s3Mock.on(PutObjectCommand, { Key: CLEAN_KEY }).resolves({ VersionId: 'vc-1' });
  s3Mock.on(GetObjectTaggingCommand, { Key: INFECTED_KEY }).resolves(tags('infected'));
  s3Mock.on(GetObjectTaggingCommand, { Key: CLEAN_KEY }).resolves(tags('clean'));
  s3Mock.on(GetObjectCommand, { Key: INFECTED_KEY }).rejects(denied());
  s3Mock
    .on(GetObjectCommand, { Key: CLEAN_KEY })
    .callsFake(() => ({ Body: body(cleanPayload(RUN_ID)) }));
  s3Mock.on(PutObjectTaggingCommand).rejects(denied());
  s3Mock.on(ListObjectVersionsCommand).resolves({
    Versions: [
      { Key: INFECTED_KEY, VersionId: 'vi-1' },
      { Key: CLEAN_KEY, VersionId: 'vc-1' },
    ],
  });
  s3Mock.on(DeleteObjectCommand).resolves({});
}

function options(overrides: Partial<SelfTestOptions> = {}): SelfTestOptions {
  return {
    env: 'dev',
    documentsBucket: DOCS,
    definitionsBucket: DEFS,
    s3: new S3Client({ region: 'eu-west-1' }),
    runId: RUN_ID,
    infectedPayload: () => FAKE_PAYLOAD,
    ...overrides,
  };
}

/** Runs the self-test while advancing the fake clock past the poll timeout. */
async function run(overrides: Partial<SelfTestOptions> = {}): Promise<SelfTestReport> {
  const promise = runSelfTest(options(overrides));
  await vi.advanceTimersByTimeAsync(POLL_TIMEOUT_MS + 10_000);
  return promise;
}

function check(report: SelfTestReport, name: string): { ok: boolean; detail?: string } | undefined {
  return report.checks.find((c) => c.name === name);
}

function deletedVersions(): { Key: string | undefined; VersionId: string | undefined }[] {
  return s3Mock
    .commandCalls(DeleteObjectCommand)
    .map((call) => ({ Key: call.args[0].input.Key, VersionId: call.args[0].input.VersionId }))
    .sort((a, b) =>
      `${a.Key ?? ''}${a.VersionId ?? ''}`.localeCompare(`${b.Key ?? ''}${b.VersionId ?? ''}`),
    );
}

beforeEach(() => {
  s3Mock.reset();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-28T10:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('[PLT-05] [NFR-012] EICAR test string (plan D13)', () => {
  it('[NFR-012] assembles the standard EICAR string at runtime (checked by SHA-256 only)', () => {
    const value = buildEicarTestString();
    expect(value).toHaveLength(68);
    expect(createHash('sha256').update(value, 'utf8').digest('hex')).toBe(EICAR_SHA256);
  });

  it('[NFR-012] uploads the assembled EICAR string when no payload is injected (in memory only)', async () => {
    mockHappyPath();
    const { infectedPayload: _injected, ...defaults } = options();
    const promise = runSelfTest(defaults);
    await vi.advanceTimersByTimeAsync(POLL_TIMEOUT_MS + 10_000);
    await promise;
    const put = s3Mock.commandCalls(PutObjectCommand, { Key: INFECTED_KEY })[0];
    const sent = put?.args[0].input.Body;
    expect(typeof sent).toBe('string');
    expect(
      createHash('sha256')
        .update(sent as string, 'utf8')
        .digest('hex'),
    ).toBe(EICAR_SHA256);
  });
});

describe('[PLT-05] [PFR-011] [NFR-012] self-test run', () => {
  it('[PFR-011] [NFR-012] reports PASS when tags, gate and tag-forgery denial are as expected', async () => {
    mockHappyPath();
    const report = await run();
    expect(report.status).toBe('PASS');
    expect(report.checks.map((c) => c.name)).toEqual([
      'DEFINITIONS_PRESENT',
      'UPLOAD_INFECTED',
      'UPLOAD_CLEAN',
      'INFECTED_TAGGED',
      'CLEAN_TAGGED',
      'INFECTED_GET_DENIED',
      'CLEAN_GET_ALLOWED',
      'TAG_FORGERY_DENIED',
      'CLEANUP',
    ]);
    expect(report.checks.every((c) => c.ok)).toBe(true);
    expect(report).toMatchObject({
      env: 'dev',
      runId: RUN_ID,
      startedAt: '2026-11-28T10:00:00.000Z',
    });
  });

  it('[PFR-011] uploads both files under uploads/selftest/<runId>/ without request tags', async () => {
    mockHappyPath();
    await run();
    const puts = s3Mock.commandCalls(PutObjectCommand).map((call) => call.args[0].input);
    expect(puts.map((input) => input.Key)).toEqual([INFECTED_KEY, CLEAN_KEY]);
    for (const input of puts) {
      expect(input.Bucket).toBe(DOCS);
      expect(input.Tagging).toBeUndefined();
    }
    expect(puts[0]?.Body).toBe(FAKE_PAYLOAD);
    expect(puts[1]?.Body).toBe(cleanPayload(RUN_ID));
    expect(s3Mock.commandCalls(HeadObjectCommand)[0]?.args[0].input).toEqual({
      Bucket: DEFS,
      Key: 'manifest.json',
    });
  });

  it('[PFR-011] attempts to forge scan-status on the clean object', async () => {
    mockHappyPath();
    await run();
    const forge = s3Mock.commandCalls(PutObjectTaggingCommand)[0]?.args[0].input;
    expect(forge?.Key).toBe(CLEAN_KEY);
    expect(forge?.Tagging?.TagSet).toEqual([{ Key: 'scan-status', Value: 'infected' }]);
  });

  it('[NFR-012] polls until the scanner tags both objects', async () => {
    mockHappyPath();
    s3Mock
      .on(GetObjectTaggingCommand, { Key: INFECTED_KEY })
      .resolvesOnce({ TagSet: [] })
      .resolvesOnce({ TagSet: [] })
      .resolves(tags('infected'));
    const promise = runSelfTest(options());
    await vi.advanceTimersByTimeAsync(4_999);
    expect(s3Mock.commandCalls(DeleteObjectCommand)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10_001);
    const report = await promise;
    expect(report.status).toBe('PASS');
    expect(s3Mock.commandCalls(GetObjectTaggingCommand, { Key: INFECTED_KEY })).toHaveLength(3);
    expect(report.durationMs).toBe(10_000);
  });

  it('[NFR-012] reports PENDING_DEFINITIONS without uploading when manifest.json is absent', async () => {
    s3Mock.on(HeadObjectCommand).rejects(awsError('NotFound', 404));
    const report = await run();
    expect(report.status).toBe('PENDING_DEFINITIONS');
    expect(report.checks).toEqual([
      { name: 'DEFINITIONS_PRESENT', ok: false, detail: 'manifest.json is absent' },
    ]);
    expect(s3Mock.commandCalls(PutObjectCommand)).toHaveLength(0);
  });

  it('[NFR-012] FAIL when manifest.json cannot be read (not a 404)', async () => {
    s3Mock.on(HeadObjectCommand).rejects(denied());
    const report = await run();
    expect(report.status).toBe('FAIL');
    expect(check(report, 'DEFINITIONS_PRESENT')).toEqual({
      name: 'DEFINITIONS_PRESENT',
      ok: false,
      detail: 'manifest.json unreadable: AccessDenied (403)',
    });
    expect(s3Mock.commandCalls(PutObjectCommand)).toHaveLength(0);
  });

  it('[NFR-012] FAIL outside dev or without bucket configuration', async () => {
    const prod = await run({ env: 'prod' });
    expect(prod.status).toBe('FAIL');
    expect(check(prod, 'CONFIGURATION')?.detail).toBe('the self-test runs in dev only');
    const noBucket = await run({ documentsBucket: '' });
    expect(noBucket.status).toBe('FAIL');
    expect(check(noBucket, 'CONFIGURATION')?.ok).toBe(false);
    expect(s3Mock.calls()).toHaveLength(0);
  });

  it('[NFR-012] FAIL after 240 s without scan tags, and cleanup still runs', async () => {
    mockHappyPath();
    s3Mock.on(GetObjectTaggingCommand).resolves({ TagSet: [] });
    const promise = runSelfTest(options());
    await vi.advanceTimersByTimeAsync(POLL_TIMEOUT_MS - 1);
    expect(s3Mock.commandCalls(DeleteObjectCommand)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    const report = await promise;
    expect(report.status).toBe('FAIL');
    expect(check(report, 'INFECTED_TAGGED')).toMatchObject({
      ok: false,
      detail: 'no scan-status tag after 240 s',
    });
    expect(check(report, 'CLEAN_TAGGED')?.ok).toBe(false);
    expect(report.durationMs).toBe(POLL_TIMEOUT_MS);
    expect(check(report, 'CLEANUP')?.ok).toBe(true);
    expect(deletedVersions()).toEqual([
      { Key: CLEAN_KEY, VersionId: 'vc-1' },
      { Key: INFECTED_KEY, VersionId: 'vi-1' },
    ]);
  });

  it('[NFR-012] shortens the poll to keep time for the checks and cleanup before the Lambda deadline', async () => {
    mockHappyPath();
    s3Mock.on(GetObjectTaggingCommand).rejects(awsError('SlowDown', 503));
    const promise = runSelfTest(options({ remainingTimeMs: () => 90_000 }));
    await vi.advanceTimersByTimeAsync(60_000);
    const report = await promise;
    expect(report.durationMs).toBe(60_000);
    expect(check(report, 'INFECTED_TAGGED')?.detail).toBe(
      'no scan-status tag after 60 s (last error: SlowDown (503))',
    );
  });

  it('[NFR-012] FAIL when the EICAR file is tagged clean instead of infected', async () => {
    mockHappyPath();
    s3Mock.on(GetObjectTaggingCommand, { Key: INFECTED_KEY }).resolves(tags('clean'));
    const report = await run();
    expect(report.status).toBe('FAIL');
    expect(check(report, 'INFECTED_TAGGED')?.detail).toBe('scan-status=clean, expected infected');
  });

  it('[NFR-012] FAIL when the clean file is tagged error', async () => {
    mockHappyPath();
    s3Mock.on(GetObjectTaggingCommand, { Key: CLEAN_KEY }).resolves(tags('error'));
    const report = await run();
    expect(report.status).toBe('FAIL');
    expect(check(report, 'CLEAN_TAGGED')?.detail).toBe('scan-status=error, expected clean');
  });

  it('[PFR-011] FAIL when GetObject on the infected file is allowed', async () => {
    mockHappyPath();
    s3Mock
      .on(GetObjectCommand, { Key: INFECTED_KEY })
      .callsFake(() => ({ Body: body(FAKE_PAYLOAD) }));
    const report = await run();
    expect(report.status).toBe('FAIL');
    expect(check(report, 'INFECTED_GET_DENIED')).toMatchObject({
      ok: false,
      detail: 'GetObject was allowed',
    });
    expect(check(report, 'CLEANUP')?.ok).toBe(true);
  });

  it('[PFR-011] FAIL when GetObject on the infected file fails for another reason than a denial', async () => {
    mockHappyPath();
    s3Mock.on(GetObjectCommand, { Key: INFECTED_KEY }).rejects(awsError('InternalError', 500));
    const report = await run();
    expect(check(report, 'INFECTED_GET_DENIED')?.detail).toBe(
      'unexpected error: InternalError (500)',
    );
    expect(report.status).toBe('FAIL');
  });

  it('[PFR-011] FAIL when GetObject on the clean file is denied', async () => {
    mockHappyPath();
    s3Mock.on(GetObjectCommand, { Key: CLEAN_KEY }).rejects(denied());
    const report = await run();
    expect(report.status).toBe('FAIL');
    expect(check(report, 'CLEAN_GET_ALLOWED')?.detail).toBe('GetObject failed: AccessDenied (403)');
  });

  it('[PFR-011] FAIL when the clean file content differs', async () => {
    mockHappyPath();
    s3Mock.on(GetObjectCommand, { Key: CLEAN_KEY }).callsFake(() => ({ Body: body('other') }));
    const report = await run();
    expect(check(report, 'CLEAN_GET_ALLOWED')?.detail).toBe(
      'GetObject returned unexpected content',
    );
  });

  it('[PFR-011] FAIL when PutObjectTagging (tag forgery) is allowed', async () => {
    mockHappyPath();
    s3Mock.on(PutObjectTaggingCommand).resolves({});
    const report = await run();
    expect(report.status).toBe('FAIL');
    expect(check(report, 'TAG_FORGERY_DENIED')?.detail).toBe('PutObjectTagging was allowed');
  });

  it('[PFR-011] FAIL when PutObjectTagging fails with a non-denial error', async () => {
    mockHappyPath();
    s3Mock.on(PutObjectTaggingCommand).rejects(awsError('InvalidTag', 400));
    const report = await run();
    expect(check(report, 'TAG_FORGERY_DENIED')?.detail).toBe('unexpected error: InvalidTag (400)');
  });

  it('[NFR-012] FAIL and cleanup of the uploaded object when the second upload fails', async () => {
    mockHappyPath();
    s3Mock.on(PutObjectCommand, { Key: CLEAN_KEY }).rejects(awsError('InternalError', 500));
    s3Mock
      .on(ListObjectVersionsCommand)
      .resolves({ Versions: [{ Key: INFECTED_KEY, VersionId: 'vi-1' }] });
    const report = await run();
    expect(report.status).toBe('FAIL');
    expect(check(report, 'UPLOAD_CLEAN')).toMatchObject({
      ok: false,
      detail: 'InternalError (500)',
    });
    expect(check(report, 'INFECTED_TAGGED')?.detail).toBe('skipped: upload failed');
    expect(s3Mock.commandCalls(GetObjectTaggingCommand)).toHaveLength(0);
    expect(deletedVersions()).toEqual([{ Key: INFECTED_KEY, VersionId: 'vi-1' }]);
  });

  it('[NFR-012] deletes every listed version and delete marker of the run prefix (paginated)', async () => {
    mockHappyPath();
    s3Mock
      .on(ListObjectVersionsCommand)
      .resolvesOnce({
        Versions: [
          { Key: INFECTED_KEY, VersionId: 'vi-1' },
          { Key: INFECTED_KEY, VersionId: 'vi-0' },
        ],
        IsTruncated: true,
        NextKeyMarker: INFECTED_KEY,
        NextVersionIdMarker: 'vi-0',
      })
      .resolvesOnce({
        Versions: [{ Key: CLEAN_KEY, VersionId: 'vc-1' }],
        DeleteMarkers: [{ Key: CLEAN_KEY, VersionId: 'dm-1' }],
        IsTruncated: false,
      });
    const report = await run();
    expect(report.status).toBe('PASS');
    const lists = s3Mock.commandCalls(ListObjectVersionsCommand).map((call) => call.args[0].input);
    expect(lists[0]).toEqual({ Bucket: DOCS, Prefix: PREFIX });
    expect(lists[1]).toEqual({
      Bucket: DOCS,
      Prefix: PREFIX,
      KeyMarker: INFECTED_KEY,
      VersionIdMarker: 'vi-0',
    });
    expect(deletedVersions()).toEqual([
      { Key: CLEAN_KEY, VersionId: 'dm-1' },
      { Key: CLEAN_KEY, VersionId: 'vc-1' },
      { Key: INFECTED_KEY, VersionId: 'vi-0' },
      { Key: INFECTED_KEY, VersionId: 'vi-1' },
    ]);
    expect(check(report, 'CLEANUP')?.detail).toBe('deleted 4 version(s)');
  });

  it('[NFR-012] falls back to the known versions when the version listing is denied', async () => {
    mockHappyPath();
    s3Mock.on(ListObjectVersionsCommand).rejects(denied());
    const report = await run();
    expect(report.status).toBe('PASS');
    expect(check(report, 'CLEANUP')?.detail).toBe(
      'version listing unavailable (AccessDenied (403)), deleted known versions only',
    );
    expect(deletedVersions()).toHaveLength(2);
  });

  it('[NFR-012] deletes without version id when the bucket returned none', async () => {
    mockHappyPath();
    s3Mock.on(PutObjectCommand).resolves({});
    s3Mock.on(ListObjectVersionsCommand).resolves({});
    await run();
    expect(deletedVersions()).toEqual([
      { Key: CLEAN_KEY, VersionId: undefined },
      { Key: INFECTED_KEY, VersionId: undefined },
    ]);
  });

  it('[NFR-012] FAIL when a deletion fails, after trying every version', async () => {
    mockHappyPath();
    s3Mock.on(DeleteObjectCommand, { Key: INFECTED_KEY }).rejects(denied());
    const report = await run();
    expect(report.status).toBe('FAIL');
    expect(check(report, 'CLEANUP')?.detail).toBe('1 of 2 deletions failed: AccessDenied (403)');
    expect(s3Mock.commandCalls(DeleteObjectCommand)).toHaveLength(2);
  });

  it('[NFR-012] reports an unexpected error and still cleans up', async () => {
    mockHappyPath();
    const report = await run({
      // A throwing payload factory stands in for any failure outside the per-step handling.
      infectedPayload: () => {
        throw new Error('boom');
      },
    });
    expect(report.status).toBe('FAIL');
    expect(check(report, 'UNEXPECTED_ERROR')).toMatchObject({
      ok: false,
      detail: 'unexpected error: Error',
    });
    expect(check(report, 'CLEANUP')?.ok).toBe(true);
  });
});

describe('[PLT-05] [NFR-012] handler and helpers', () => {
  it('[NFR-012] handler reads APP_ENV, DOCUMENTS_BUCKET and AV_DEFINITIONS_BUCKET', async () => {
    vi.stubEnv('APP_ENV', 'dev');
    vi.stubEnv('DOCUMENTS_BUCKET', DOCS);
    vi.stubEnv('AV_DEFINITIONS_BUCKET', DEFS);
    s3Mock.on(HeadObjectCommand).rejects(awsError('NotFound', 404));
    const report = await handler({}, { getRemainingTimeInMillis: () => 300_000 } as never);
    expect(report.status).toBe('PENDING_DEFINITIONS');
    expect(s3Mock.commandCalls(HeadObjectCommand)[0]?.args[0].input.Bucket).toBe(DEFS);
  });

  it('[NFR-012] handler returns FAIL without configuration', async () => {
    vi.stubEnv('APP_ENV', 'dev');
    vi.stubEnv('DOCUMENTS_BUCKET', '');
    vi.stubEnv('AV_DEFINITIONS_BUCKET', '');
    const report = await handler({});
    expect(report.status).toBe('FAIL');
  });

  it('[NFR-012] run ids are key-safe and unique', () => {
    const date = new Date('2026-11-28T10:00:00.123Z');
    const a = newRunId(date);
    expect(a).toMatch(/^20261128t100000123z-[0-9a-f]{8}$/);
    expect(newRunId(date)).not.toBe(a);
  });

  it('[NFR-012] error labels never include the message', () => {
    expect(errorLabel(Object.assign(new Error('secret key uploads/x'), { name: 'Boom' }))).toBe(
      'Boom',
    );
    expect(errorLabel('text')).toBe('Error');
  });
});
