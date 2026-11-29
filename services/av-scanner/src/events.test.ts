import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import type { ScanCompletedDetail } from '@truffe-pet-health/shared/events/scan-completed';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { EventPublishError, InvalidScanEventError } from './errors.ts';
import { publishScanCompleted } from './events.ts';

const ebMock = mockClient(EventBridgeClient);

const DETAIL: ScanCompletedDetail = {
  env: 'dev',
  bucket: 'truffe-pet-health-dev-documents-000000000000',
  key: 'uploads/selftest/01JDZ0000000000000000000AA/eicar.txt',
  versionId: '3HL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY',
  status: 'infected',
  signature: 'Eicar-Test-Signature',
  engine: 'clamav-1.5.5',
  dbVersion: 'daily-27480',
  scannedAt: '2026-11-28T10:00:05Z',
};

beforeEach(() => {
  ebMock.reset();
});

describe('[PLT-05] [PFR-012] ScanCompleted publication', () => {
  it('[PFR-012] publishes source truffe.av, detail-type ScanCompleted, the detail with env', async () => {
    ebMock.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [{ EventId: 'evt-1' }] });
    await expect(publishScanCompleted(DETAIL)).resolves.toBe('evt-1');
    const entries = ebMock.commandCalls(PutEventsCommand)[0]?.args[0].input.Entries;
    expect(entries).toHaveLength(1);
    expect(entries?.[0]?.Source).toBe('truffe.av');
    expect(entries?.[0]?.DetailType).toBe('ScanCompleted');
    expect(entries?.[0]?.EventBusName).toBeUndefined();
    expect(JSON.parse(entries?.[0]?.Detail ?? '{}')).toEqual(DETAIL);
  });

  it('[PFR-012] rejects a clean detail with a signature before any call', async () => {
    const error: unknown = await publishScanCompleted({ ...DETAIL, status: 'clean' }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(InvalidScanEventError);
    expect((error as InvalidScanEventError).paths).toEqual(['signature']);
    expect(ebMock.calls()).toHaveLength(0);
  });

  it('[PFR-012] rejects a bucket of the other env (CF-1) and keys outside the scanned prefixes', async () => {
    await expect(
      publishScanCompleted({ ...DETAIL, bucket: 'truffe-pet-health-prod-documents-000000000000' }),
    ).rejects.toBeInstanceOf(InvalidScanEventError);
    const error: unknown = await publishScanCompleted({ ...DETAIL, key: 'exports/x.zip' }).catch(
      (e: unknown) => e,
    );
    expect((error as InvalidScanEventError).paths).toEqual(['key']);
    // Error messages hold field paths only, never values (object keys contain the owner sub).
    expect((error as Error).message).not.toContain('exports/x.zip');
  });

  it('[PFR-012] rejects a detail without env', async () => {
    const { env: _env, ...withoutEnv } = DETAIL;
    await expect(
      publishScanCompleted(withoutEnv as unknown as ScanCompletedDetail),
    ).rejects.toThrow(/env/);
  });

  it('[PFR-012] throws EventPublishError on a failed entry', async () => {
    ebMock.on(PutEventsCommand).resolves({
      FailedEntryCount: 1,
      Entries: [{ ErrorCode: 'InternalFailure', ErrorMessage: 'x' }],
    });
    const error: unknown = await publishScanCompleted(DETAIL).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EventPublishError);
    expect((error as EventPublishError).awsErrorCode).toBe('InternalFailure');
  });

  it('[PFR-012] throws EventPublishError when no event id is returned', async () => {
    ebMock.on(PutEventsCommand).resolves({});
    await expect(publishScanCompleted(DETAIL)).rejects.toThrow(/unknown error/);
  });
});

describe('[PLT-05] [PFR-012] ScanCompleted detail validation (gap cases)', () => {
  beforeEach(() => {
    ebMock.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [{ EventId: 'evt-2' }] });
  });

  async function pathsOf(detail: unknown): Promise<readonly string[]> {
    const error: unknown = await publishScanCompleted(detail as ScanCompletedDetail).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(InvalidScanEventError);
    expect(ebMock.calls()).toHaveLength(0);
    return (error as InvalidScanEventError).paths;
  }

  it.each(['infected', 'error'] as const)(
    '[PFR-012] publishes a %s detail carrying a signature',
    async (status) => {
      await expect(
        publishScanCompleted({ ...DETAIL, status, signature: 'Heuristics.Limits.Exceeded' }),
      ).resolves.toBe('evt-2');
      const entry = ebMock.commandCalls(PutEventsCommand)[0]?.args[0].input.Entries?.[0];
      expect(JSON.parse(entry?.Detail ?? '{}')).toMatchObject({ status });
    },
  );

  it('[PFR-012] publishes a clean detail without signature and without versionId', async () => {
    const { signature: _s, versionId: _v, ...rest } = DETAIL;
    await expect(publishScanCompleted({ ...rest, status: 'clean' })).resolves.toBe('evt-2');
  });

  it('[PFR-012] accepts a vault/ key', async () => {
    await expect(publishScanCompleted({ ...DETAIL, key: 'vault/sub-1/doc.pdf' })).resolves.toBe(
      'evt-2',
    );
  });

  it('[PFR-012] rejects an unknown status', async () => {
    expect(await pathsOf({ ...DETAIL, status: 'pending' })).toEqual(['status']);
  });

  it('[PFR-012] rejects an unknown env', async () => {
    expect(await pathsOf({ ...DETAIL, env: 'staging' })).toContain('env');
  });

  it('[PFR-012] rejects engine and dbVersion outside the data-model formats', async () => {
    expect(await pathsOf({ ...DETAIL, engine: '1.5.5', dbVersion: '27480' })).toEqual([
      'engine',
      'dbVersion',
    ]);
  });

  it('[PFR-012] rejects a scannedAt that is not an ISO datetime', async () => {
    expect(await pathsOf({ ...DETAIL, scannedAt: 'yesterday' })).toEqual(['scannedAt']);
  });

  it('[PFR-012] rejects a signature above 256 characters', async () => {
    expect(await pathsOf({ ...DETAIL, status: 'infected', signature: 'A'.repeat(257) })).toEqual([
      'signature',
    ]);
  });

  it('[PFR-012] rejects unknown extra properties (strict contract)', async () => {
    expect(await pathsOf({ ...DETAIL, extra: 'x' })).toEqual(['(root)']);
  });

  it('[PFR-012] rejects a bucket that is not a documents bucket', async () => {
    expect(await pathsOf({ ...DETAIL, bucket: 'some-other-bucket' })).toEqual(['bucket']);
  });

  it('[PFR-012] never leaks detail values in the error message', async () => {
    const error: unknown = await publishScanCompleted({
      ...DETAIL,
      key: 'uploads/owner-sub-secret/x.pdf',
      scannedAt: 'nope',
    }).catch((e: unknown) => e);
    expect((error as Error).message).not.toContain('owner-sub-secret');
  });
});
