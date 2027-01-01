import {
  CreateBackupCommand,
  DeleteBackupCommand,
  DeleteTableCommand,
  DescribeBackupCommand,
  DescribeTableCommand,
  DynamoDBClient,
  GetItemCommand,
  ResourceNotFoundException,
  RestoreTableFromBackupCommand,
  ScanCommand,
} from '@aws-sdk/client-dynamodb';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  DOCUMENTS_BUCKET,
  GuardError,
  SOURCE_TABLE,
  assertDevName,
  assertGuards,
  drillTableName,
  hashItem,
  pickSample,
  runDrill,
  type Deps,
} from './restore-drill.ts';

const ddbMock = mockClient(DynamoDBClient);
const s3Mock = mockClient(S3Client);

let clock = 0;
const deps = (): Deps => ({
  ddb: new DynamoDBClient({ region: 'eu-west-1' }),
  s3: new S3Client({ region: 'eu-west-1' }),
  now: () => clock,
  sleep: (ms) => {
    clock += ms;
    return Promise.resolve();
  },
  log: () => undefined,
});

const item = { PK: { S: 'USER#abc' }, SK: { S: 'PROFILE' }, v: { S: 'x' } };

function happyPath(opts: { mismatch?: boolean } = {}) {
  ddbMock.reset();
  s3Mock.reset();
  clock = 0;
  let restoredGone = false;
  ddbMock.on(DescribeTableCommand, { TableName: SOURCE_TABLE }).resolves({
    Table: { TableArn: `arn:aws:dynamodb:eu-west-1:704031302855:table/${SOURCE_TABLE}` },
  });
  ddbMock
    .on(CreateBackupCommand)
    .resolves({ BackupDetails: { BackupArn: 'arn:backup/1', BackupStatus: 'CREATING' } as never });
  ddbMock
    .on(DescribeBackupCommand)
    .resolvesOnce({ BackupDescription: { BackupDetails: { BackupStatus: 'CREATING' } } as never })
    .resolves({ BackupDescription: { BackupDetails: { BackupStatus: 'AVAILABLE' } } as never });
  ddbMock.on(RestoreTableFromBackupCommand).resolves({});
  ddbMock.on(DescribeTableCommand, { TableName: SOURCE_TABLE }).resolves({
    Table: { TableArn: `arn:aws:dynamodb:eu-west-1:704031302855:table/${SOURCE_TABLE}` },
  });
  ddbMock.on(DescribeTableCommand).callsFake((i: { TableName: string }) => {
    if (i.TableName === SOURCE_TABLE)
      return {
        Table: { TableArn: `arn:aws:dynamodb:eu-west-1:704031302855:table/${SOURCE_TABLE}` },
      };
    if (restoredGone) throw new ResourceNotFoundException({ message: 'gone', $metadata: {} });
    return { Table: { TableStatus: 'ACTIVE' } };
  });
  ddbMock.on(DeleteTableCommand).callsFake(() => {
    restoredGone = true;
    return {};
  });
  ddbMock.on(DeleteBackupCommand).resolves({});
  ddbMock.on(ScanCommand).resolves({ Count: 1, Items: [{ PK: item.PK, SK: item.SK }] });
  ddbMock.on(GetItemCommand, { TableName: SOURCE_TABLE }).resolves({ Item: item });
  ddbMock.on(GetItemCommand).callsFake((i: { TableName: string }) => ({
    Item: i.TableName === SOURCE_TABLE ? item : opts.mismatch ? { ...item, v: { S: 'y' } } : item,
  }));

  const bodies: string[] = [];
  s3Mock.on(PutObjectCommand).callsFake((i: { Body: string }) => {
    bodies.push(i.Body);
    return { VersionId: `v${bodies.length}` };
  });
  s3Mock
    .on(DeleteObjectCommand)
    .callsFake((i: { VersionId?: string }) =>
      i.VersionId ? {} : { DeleteMarker: true, VersionId: 'dm1' },
    );
  s3Mock.on(CopyObjectCommand).callsFake(() => {
    bodies.push('drill-v1');
    return {};
  });
  s3Mock.on(GetObjectCommand).callsFake(
    () =>
      ({
        Body: { transformToString: () => Promise.resolve(bodies[bodies.length - 1]) },
      }) as never,
  );
  let listed = 0;
  s3Mock.on(ListObjectVersionsCommand).callsFake(() => {
    listed++;
    return listed === 1
      ? { Versions: [{ Key: 'drill/restore-drill-x.txt', VersionId: 'v1' }] }
      : {};
  });
}

describe('guards', () => {
  const base = {
    confirm: true,
    region: 'eu-west-1',
    table: SOURCE_TABLE,
    bucket: DOCUMENTS_BUCKET,
    target: 'truffe-pet-health-dev-restore-drill-1',
  };
  it('accepts the dev main table', () => expect(() => assertGuards(base)).not.toThrow());
  it('refuses without --confirm', () =>
    expect(() => assertGuards({ ...base, confirm: false })).toThrow(GuardError));
  it('refuses a prod table', () =>
    expect(() => assertGuards({ ...base, table: 'truffe-pet-health-prod-main' })).toThrow(
      GuardError,
    ));
  it('refuses another dev table (audit)', () =>
    expect(() => assertGuards({ ...base, table: 'truffe-pet-health-dev-audit' })).toThrow(
      GuardError,
    ));
  it('refuses a name without -dev-', () =>
    expect(() => assertDevName('other-table', 't')).toThrow(GuardError));
  it('refuses a wrong region', () =>
    expect(() => assertGuards({ ...base, region: 'us-east-1' })).toThrow(GuardError));
  it('refuses a prod bucket', () =>
    expect(() => assertGuards({ ...base, bucket: 'truffe-pet-health-prod-documents-1' })).toThrow(
      GuardError,
    ));
  it('names the target with a timestamp', () =>
    expect(drillTableName(new Date('2027-01-01T10:20:30Z'))).toBe(
      'truffe-pet-health-dev-restore-drill-20270101102030',
    ));
});

describe('helpers', () => {
  it('hash is key-order independent and 64 hex chars', () => {
    expect(hashItem({ a: { S: '1' }, b: { N: '2' } })).toBe(
      hashItem({ b: { N: '2' }, a: { S: '1' } }),
    );
    expect(hashItem(item)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('sample takes PROFILE and META first and at most 12', () => {
    const keys = Array.from({ length: 40 }, (_, i) => ({
      PK: { S: `P#${i}` },
      SK: { S: i === 5 ? 'PROFILE' : i === 9 ? 'META' : `R#${i}` },
    }));
    const s = pickSample(keys);
    expect(s).toHaveLength(12);
    expect(s[0]!.SK!.S).toBe('PROFILE');
    expect(s[1]!.SK!.S).toBe('META');
  });
});

describe('runDrill', () => {
  beforeEach(() => happyPath());

  it('passes, restores with PAY_PER_REQUEST and cleans up', async () => {
    const r = await runDrill(deps(), { confirm: true, region: 'eu-west-1' });
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.samples.every((s) => s.match)).toBe(true);
    expect(r.s3).toEqual({ deleteRestore: true, versionRestore: true });
    expect(r.cleanup).toEqual({ tableDeleted: true, backupDeleted: true, s3Cleaned: true });
    expect(
      ddbMock.commandCalls(RestoreTableFromBackupCommand)[0]!.args[0].input.BillingModeOverride,
    ).toBe('PAY_PER_REQUEST');
    expect(ddbMock.commandCalls(DeleteBackupCommand)).toHaveLength(1);
  });

  it('never writes to the source table', async () => {
    await runDrill(deps(), { confirm: true, region: 'eu-west-1' });
    const deletes = ddbMock.commandCalls(DeleteTableCommand).map((c) => c.args[0].input.TableName);
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain('-dev-restore-drill-');
  });

  it('refuses without --confirm and calls nothing', async () => {
    await expect(runDrill(deps(), { confirm: false, region: 'eu-west-1' })).rejects.toThrow(
      GuardError,
    );
    expect(ddbMock.calls()).toHaveLength(0);
    expect(s3Mock.calls()).toHaveLength(0);
  });

  it('reports a checksum mismatch and still cleans up', async () => {
    happyPath({ mismatch: true });
    const r = await runDrill(deps(), { confirm: true, region: 'eu-west-1' });
    expect(r.ok).toBe(false);
    expect(r.cleanup.tableDeleted && r.cleanup.backupDeleted).toBe(true);
  });

  it('deletes table and backup when the restore step fails', async () => {
    ddbMock.on(RestoreTableFromBackupCommand).rejects(new Error('boom'));
    const r = await runDrill(deps(), { confirm: true, region: 'eu-west-1' });
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain('boom');
    expect(ddbMock.commandCalls(DeleteBackupCommand)).toHaveLength(1);
  });

  it('bounds every wait to 30 minutes', async () => {
    ddbMock
      .on(DescribeBackupCommand)
      .resolves({ BackupDescription: { BackupDetails: { BackupStatus: 'CREATING' } } as never });
    const r = await runDrill(deps(), { confirm: true, region: 'eu-west-1' });
    expect(r.ok).toBe(false);
    expect(r.errors.join()).toContain('timeout (30 min)');
    expect(clock).toBeLessThanOrEqual(31 * 60 * 1000 + 10_000);
    expect(ddbMock.commandCalls(DeleteBackupCommand)).toHaveLength(1);
  });

  it('does not print item values', async () => {
    const lines: string[] = [];
    const d = { ...deps(), log: (l: string) => lines.push(l) };
    const r = await runDrill(d, { confirm: true, region: 'eu-west-1' });
    expect(JSON.stringify(r) + lines.join()).not.toContain('USER#abc');
  });
});
