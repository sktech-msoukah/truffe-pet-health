import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { LegalManifestEntry } from '@truffe-pet-health/shared/legal/manifest';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDocClient } from '../platform/ddb.ts';

vi.mock('../platform/secrets.ts', () => ({
  deletionEvidenceHmac: () => Promise.resolve('a'.repeat(64)),
}));

import { campaignBuckets, runAccountJobs, subtractMonths, type JobDeps } from './jobs.ts';

const ddb = mockClient(getDocClient());
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const TODAY = new Date('2026-12-22T03:00:00.000Z');

const mailer = { send: vi.fn() };
const startDeletion = vi.fn();
const startPurge = vi.fn();
const describePurge = vi.fn();
const audit = vi.fn();
const getEmail = vi.fn();
const describePetPurge = vi.fn();
const startPetPurge = vi.fn();

const deps = (over: Partial<JobDeps> = {}): JobDeps => ({
  now: () => TODAY,
  mailer,
  getEmail,
  startDeletion,
  startPurge,
  describePurge,
  describePetPurge,
  startPetPurge,
  audit,
  sleep: () => Promise.resolve(),
  env: {},
  ...over,
});

const gsi = (pk: string, ...subs: string[]) => ({
  Items: subs.map((s) => ({ PK: `USER#${s}`, SK: 'ACTIVITY', GSI2PK: pk, GSI2SK: s })),
});

const queryFor = (pk: string, result: unknown) =>
  ddb.on(QueryCommand, { ExpressionAttributeValues: { ':pk': pk } }).resolves(result as never);

const getFor = (pk: string, sk: string, item?: Record<string, unknown>) =>
  ddb.on(GetCommand, { Key: { PK: pk, SK: sk } }).resolves({ Item: item });

const wmWrites = () =>
  ddb
    .commandCalls(UpdateCommand)
    .filter((c) => c.args[0].input.Key?.PK === 'SYS#JOBS')
    .map((c) => c.args[0].input);

beforeEach(() => {
  process.env.MAIN_TABLE_NAME = 'main-table';
  ddb.reset();
  ddb.on(QueryCommand).resolves({ Items: [] });
  ddb.on(GetCommand).resolves({});
  ddb.on(UpdateCommand).resolves({});
  ddb.on(DeleteCommand).resolves({});
  ddb.on(PutCommand).resolves({});
  [
    mailer.send,
    startDeletion,
    startPurge,
    describePurge,
    audit,
    getEmail,
    describePetPurge,
    startPetPurge,
  ].forEach((m) => m.mockReset());
  mailer.send.mockResolvedValue('sent');
  startDeletion.mockResolvedValue({ started: true, deletionId: 'x', requestedAt: 'x' });
  startPurge.mockResolvedValue(undefined);
  startPetPurge.mockResolvedValue(undefined);
  audit.mockResolvedValue(undefined);
  getEmail.mockResolvedValue('claire@example.com');
});

describe('[FR-215] helpers', () => {
  it('[FR-215] 36 months before the leap day 2028-02-29 is 2025-02-28', () => {
    expect(subtractMonths(new Date('2028-02-29T10:00:00Z'), 36).toISOString()).toBe(
      '2025-02-28T10:00:00.000Z',
    );
  });
});

describe('[FR-215] inactivity-warn', () => {
  const cutoffBucket = 'INACTIVE#2027-01';
  const arrange = (activity: Record<string, unknown> | undefined) => {
    ddb.on(QueryCommand).resolves({ Items: [] });
    queryFor(cutoffBucket, gsi(cutoffBucket, SUB));
    getFor(`USER#${SUB}`, 'ACTIVITY', activity);
    getFor(`USER#${SUB}`, 'PROFILE', {
      status: 'active',
      language: 'en',
      timeZone: 'Europe/Dublin',
    });
  };
  const run = () =>
    runAccountJobs(
      { phase: 'inactivity-warn' },
      deps({ now: () => new Date('2030-01-10T03:00:00Z') }),
    );

  it('[FR-215] warns a user inactive for 36 months and moves it to PURGEDUE today + 30 d', async () => {
    arrange({ GSI2PK: cutoffBucket, lastSignInAt: '2027-01-01T10:00:00Z' });
    await run();
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({ template: 'inactivityWarning', lang: 'en' }),
    );
    const upd = ddb
      .commandCalls(UpdateCommand)
      .map((c) => c.args[0].input)
      .find((i) => i.Key?.SK === 'ACTIVITY')!;
    expect(upd.ExpressionAttributeValues).toMatchObject({
      ':g1': 'PURGEDUE#2030-02-09',
      ':due': '2030-02-09',
      ':inactiveKey': cutoffBucket,
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'account.inactivity.warned' }),
    );
  });

  const warnDateFor = async (timeZone: string): Promise<string> => {
    ddb.on(QueryCommand).resolves({ Items: [] });
    queryFor(cutoffBucket, gsi(cutoffBucket, SUB));
    getFor(`USER#${SUB}`, 'ACTIVITY', {
      GSI2PK: cutoffBucket,
      lastSignInAt: '2027-01-01T10:00:00Z',
    });
    getFor(`USER#${SUB}`, 'PROFILE', { status: 'active', language: 'en', timeZone });
    await run();
    return (mailer.send.mock.calls[0]![0] as { params: { date: string } }).params.date;
  };

  // purge date = 2030-01-10 03:00 UTC + 30 days = 2030-02-09 03:00 UTC (winter time in every zone below)
  it('[FR-019] [FR-215] the inactivity warning date is shown in the profile time zone (CL-07)', async () => {
    const date = await warnDateFor('Pacific/Auckland');
    expect(date).toContain('09 Feb 2030');
    expect(date).toContain('16:00');
    expect(date).not.toContain('03:00');
  });

  it('[FR-019] [FR-215] an invalid profile zone falls back to Europe/Paris, never UTC', async () => {
    const date = await warnDateFor('Not/A_Zone');
    expect(date).toContain('04:00');
    expect(date).not.toContain('03:00');
  });

  it('[FR-215] a user signed in after the 36-month threshold is not warned (boundary)', async () => {
    arrange({ GSI2PK: cutoffBucket, lastSignInAt: '2027-01-10T04:00:00Z' });
    await run();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('[FR-215] a concurrent sign-in wins: condition failure schedules nothing and audits nothing', async () => {
    arrange({ GSI2PK: cutoffBucket, lastSignInAt: '2027-01-01T10:00:00Z' });
    const err = Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' });
    ddb.on(UpdateCommand, { Key: { PK: `USER#${SUB}`, SK: 'ACTIVITY' } }).rejects(err);
    const out = await run();
    expect(audit).not.toHaveBeenCalled();
    expect(out[0]).toMatchObject({ raced: 1, scheduled: 0 });
  });

  it('[FR-215] a failed notice increments noticeAttempts and keeps the INACTIVE bucket', async () => {
    arrange({ GSI2PK: cutoffBucket, lastSignInAt: '2027-01-01T10:00:00Z', noticeAttempts: 2 });
    mailer.send.mockResolvedValue('failed');
    await run();
    const upd = ddb
      .commandCalls(UpdateCommand)
      .map((c) => c.args[0].input)
      .find((i) => i.Key?.SK === 'ACTIVITY')!;
    expect(upd.UpdateExpression).toBe('ADD noticeAttempts :one');
    expect(audit).not.toHaveBeenCalled();
  });

  it('[FR-215] a skipped warning (no email sender) does not schedule the deletion', async () => {
    arrange({ GSI2PK: cutoffBucket, lastSignInAt: '2027-01-01T10:00:00Z' });
    mailer.send.mockResolvedValue('skipped');
    const out = await run();
    expect(out[0]).toMatchObject({ scheduled: 0, retry: 1 });
    expect(audit).not.toHaveBeenCalled();
    expect(
      ddb.commandCalls(UpdateCommand).some((c) => c.args[0].input.Key?.SK === 'ACTIVITY'),
    ).toBe(false);
  });

  it('[FR-215] after 7 failed notices the deletion is scheduled with reason notice_undeliverable', async () => {
    arrange({ GSI2PK: cutoffBucket, lastSignInAt: '2027-01-01T10:00:00Z', noticeAttempts: 6 });
    mailer.send.mockResolvedValue('failed');
    await run();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'account.inactivity.warned',
        reason: 'notice_undeliverable',
      }),
    );
  });
});

describe('[FR-215] inactivity-purge watermark (F-03)', () => {
  const run = (event = {}, over: Partial<JobDeps> = {}) =>
    runAccountJobs({ phase: 'inactivity-purge', ...event }, deps(over));
  const arrangeUser = (sub = SUB) =>
    getFor(`USER#${sub}`, 'PROFILE', { status: 'active', language: 'fr' });

  it('[FR-215] absent watermark queries only today and deletes the due account', async () => {
    queryFor('PURGEDUE#2026-12-22', gsi('PURGEDUE#2026-12-22', SUB));
    arrangeUser();
    await run();
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(1);
    expect(startDeletion).toHaveBeenCalledWith(
      SUB,
      expect.objectContaining({
        trigger: 'inactivity',
        purgeDueKey: 'PURGEDUE#2026-12-22',
        email: 'claire@example.com',
      }),
      expect.anything(),
    );
    expect(wmWrites()[0]!.ExpressionAttributeValues).toMatchObject({ ':a0': '2026-12-22' });
  });

  it('[FR-215] catch-up after a 10-day outage queries all 10 dates and ends the watermark at today', async () => {
    ddb.on(GetCommand, { Key: { PK: 'SYS#JOBS', SK: 'inactivity' } }).resolves({
      Item: { purgeDueLastDateDone: '2026-12-12' },
    });
    queryFor('PURGEDUE#2026-12-15', gsi('PURGEDUE#2026-12-15', SUB));
    arrangeUser();
    await run();
    const dates = ddb
      .commandCalls(QueryCommand)
      .map((c) => c.args[0].input.ExpressionAttributeValues![':pk'] as string);
    expect(dates).toEqual(
      Array.from({ length: 10 }, (_, i) => `PURGEDUE#2026-12-${String(13 + i).padStart(2, '0')}`),
    );
    expect(startDeletion).toHaveBeenCalledTimes(1);
    expect(wmWrites().at(-1)!.ExpressionAttributeValues).toMatchObject({ ':a0': '2026-12-22' });
  });

  it('[FR-215] the watermark does not move past a date with a failed deletion', async () => {
    ddb.on(GetCommand, { Key: { PK: 'SYS#JOBS', SK: 'inactivity' } }).resolves({
      Item: { purgeDueLastDateDone: '2026-12-19' },
    });
    queryFor('PURGEDUE#2026-12-21', gsi('PURGEDUE#2026-12-21', SUB));
    arrangeUser();
    startDeletion.mockRejectedValue(new Error('boom'));
    const out = await run();
    expect(wmWrites().at(-1)!.ExpressionAttributeValues).toMatchObject({ ':a0': '2026-12-20' });
    expect(out[0]).toMatchObject({ failed: 1 });
  });

  it('[FR-215] a cancelled race (inactivity_cancelled) counts as processed', async () => {
    queryFor('PURGEDUE#2026-12-22', gsi('PURGEDUE#2026-12-22', SUB));
    arrangeUser();
    startDeletion.mockResolvedValue({ started: false, reason: 'inactivity_cancelled' });
    const out = await run();
    expect(out[0]).toMatchObject({ cancelled: 1 });
    expect(wmWrites()).toHaveLength(1);
  });

  it('[FR-215] with asOf: queries asOf-30 d .. asOf and leaves the watermark untouched', async () => {
    const out = await run(
      { asOf: '2026-12-22T03:00:00Z' },
      { env: { ALLOW_CLOCK_OVERRIDE: 'true' } },
    );
    const dates = ddb
      .commandCalls(QueryCommand)
      .map((c) => c.args[0].input.ExpressionAttributeValues![':pk'] as string);
    expect(dates).toHaveLength(31);
    expect(dates[0]).toBe('PURGEDUE#2026-11-22');
    expect(dates[30]).toBe('PURGEDUE#2026-12-22');
    expect(wmWrites()).toHaveLength(0);
    expect(out[0]).toMatchObject({ dates: 31 });
  });

  it('[FR-215] clock override is refused when ALLOW_CLOCK_OVERRIDE is not true', async () => {
    await expect(run({ asOf: '2026-12-22T03:00:00Z' })).rejects.toThrow(
      'CLOCK_OVERRIDE_NOT_ALLOWED',
    );
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it('[NFR-029] stops at the time budget without advancing past unprocessed dates', async () => {
    ddb.on(GetCommand, { Key: { PK: 'SYS#JOBS', SK: 'inactivity' } }).resolves({
      Item: { purgeDueLastDateDone: '2026-12-19' },
    });
    let t = 0;
    const out = await run({}, { clock: () => (t += 5 * 60_000), budgetMs: 8 * 60_000 });
    expect(out[0]).toMatchObject({ stopped: 'budget' });
  });
});

describe('[FR-215] reconcile', () => {
  const pending = () => {
    ddb.on(QueryCommand).resolves({
      Items: [{ PK: 'DELETION#h', SK: 'DELETION#h', GSI2PK: 'PURGEPENDING', GSI2SK: 'x' }],
    });
    ddb.on(GetCommand).resolves({
      Item: {
        deletionId: 'D1',
        pendingSub: SUB,
        trigger: 'user',
        requestedAt: '2026-12-22T00:00:00Z',
      },
    });
  };
  const run = () => runAccountJobs({ phase: 'reconcile' }, deps());

  it('[FR-024] restarts a failed execution with the name <deletionId>-r1', async () => {
    pending();
    describePurge.mockImplementation((n: string) =>
      Promise.resolve(n === 'D1' ? 'FAILED' : 'ABSENT'),
    );
    await run();
    expect(startPurge).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'D1-r1',
        input: expect.objectContaining({ sub: SUB, deletionId: 'D1' }) as unknown,
      }),
    );
  });

  it('[FR-024] restarts again with -r2 when -r1 failed too', async () => {
    pending();
    describePurge.mockImplementation((n: string) =>
      Promise.resolve(n === 'D1' || n === 'D1-r1' ? 'TIMED_OUT' : 'ABSENT'),
    );
    await run();
    expect(startPurge).toHaveBeenCalledWith(expect.objectContaining({ name: 'D1-r2' }));
  });

  it('[FR-024] leaves a running execution alone and starts an absent one under the original name', async () => {
    pending();
    describePurge.mockResolvedValue('RUNNING');
    await run();
    expect(startPurge).not.toHaveBeenCalled();
    describePurge.mockImplementation(() => Promise.resolve('ABSENT'));
    await run();
    expect(startPurge).toHaveBeenCalledWith(expect.objectContaining({ name: 'D1' }));
  });

  const DOCID = '01JDX5K8Q2N3V4W5X6Y7Z8DOCX';
  const staleDoc = (status: string) => {
    ddb.on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'DOCDELETE' } as never }).resolves({
      Items: [{ PK: `USER#${SUB}`, SK: `DOC#${DOCID}` }],
    });
    getFor(`USER#${SUB}`, `DOC#${DOCID}`, {
      PK: `USER#${SUB}`,
      SK: `DOC#${DOCID}`,
      ownerId: SUB,
      status,
      deleteStep: 'item',
      sizeBytes: 5,
    });
  };

  it('[NFR-020] [CL-29] resumes a document stuck in deleting: GSI2 DOCDELETE older than 1 h, ≤ 100, strong GetItem, logs the count', async () => {
    staleDoc('deleting');
    ddb.on(TransactWriteCommand).resolves({});
    const out = await run();
    const q = ddb
      .commandCalls(QueryCommand)
      .map((c) => c.args[0].input)
      .find((i) => i.ExpressionAttributeValues?.[':pk'] === 'DOCDELETE')!;
    expect(q).toMatchObject({ IndexName: 'GSI2', Limit: 100 });
    expect(q.ExpressionAttributeValues?.[':cutoff']).toBe('2026-12-22T02:00:00.000Z');
    expect(
      ddb
        .commandCalls(GetCommand)
        .some(
          (c) =>
            c.args[0].input.Key?.SK === `DOC#${DOCID}` && c.args[0].input.ConsistentRead === true,
        ),
    ).toBe(true);
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(tx[0]!.Delete!.Key).toEqual({ PK: `USER#${SUB}`, SK: `DOC#${DOCID}` });
    expect(out[0]).toMatchObject({ documentsReconciled: 1 });
  });

  it('[NFR-020] [CL-29] a document that is no longer deleting is skipped', async () => {
    staleDoc('available');
    const out = await run();
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(out[0]).toMatchObject({ documentsReconciled: 0 });
  });

  const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
  const stalePet = () => {
    ddb.on(QueryCommand, { ExpressionAttributeValues: { ':pk': 'PETPURGE' } as never }).resolves({
      Items: [{ PK: `PET#${PET}`, SK: 'META', GSI2PK: 'PETPURGE', GSI2SK: `x#${PET}` }],
    });
    getFor(`PET#${PET}`, 'META', { ownerId: SUB, status: 'deleting' });
  };

  it('[FR-055] restarts a stale pet purge (GSI2 PETPURGE older than 1 h, no running execution) with <petId>-r1', async () => {
    stalePet();
    describePetPurge.mockImplementation((n: string) =>
      Promise.resolve(n === PET ? 'FAILED' : 'ABSENT'),
    );
    await run();
    const q = ddb
      .commandCalls(QueryCommand)
      .map((c) => c.args[0].input)
      .find((i) => i.ExpressionAttributeValues?.[':pk'] === 'PETPURGE')!;
    expect(q).toMatchObject({ IndexName: 'GSI2' });
    expect(q.ExpressionAttributeValues![':cutoff']).toBe('2026-12-22T02:00:00.000Z');
    expect(startPetPurge).toHaveBeenCalledWith({
      name: `${PET}-r1`,
      input: { sub: SUB, petId: PET },
    });
  });

  it('[FR-055] leaves a fresh (running) pet purge alone and starts an absent one under the petId', async () => {
    stalePet();
    describePetPurge.mockResolvedValue('RUNNING');
    await run();
    expect(startPetPurge).not.toHaveBeenCalled();
    describePetPurge.mockResolvedValue('ABSENT');
    await run();
    expect(startPetPurge).toHaveBeenCalledWith(expect.objectContaining({ name: PET }));
  });

  it('[FR-055] ignores a pet that is no longer deleting (META gone or other status)', async () => {
    stalePet();
    getFor(`PET#${PET}`, 'META', { ownerId: SUB, status: 'active' });
    await run();
    expect(describePetPurge).not.toHaveBeenCalled();
  });

  const exportQueries = () =>
    ddb
      .commandCalls(QueryCommand)
      .map((c) => c.args[0].input)
      .filter((i) => i.ExpressionAttributeValues?.[':bucket'] === 'EXPORTPENDING');

  it('[FR-021] finds a stuck export through a GSI2 Query (no Scan), fails it, removes the key and deletes the gate', async () => {
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':bucket': 'EXPORTPENDING' } as never })
      .resolves({ Items: [{ PK: `USER#${SUB}`, SK: 'EXPORT#E1' }] });
    await run();
    const q = exportQueries();
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ IndexName: 'GSI2' });
    expect(q[0]!.ExpressionAttributeValues![':cutoff']).toBe('2026-12-21T03:00:00.000Z');
    const upd = ddb
      .commandCalls(UpdateCommand)
      .find((c) => c.args[0].input.Key?.SK === 'EXPORT#E1')!;
    expect(upd.args[0].input.ExpressionAttributeValues).toMatchObject({ ':failed': 'failed' });
    expect(upd.args[0].input.UpdateExpression).toContain('REMOVE #g1, #g2');
    expect(upd.args[0].input.ConditionExpression).toBe('#status = :pending');
    expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input.Key).toEqual({
      PK: `USER#${SUB}`,
      SK: 'EXPORTGATE',
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'account.export.failed' }),
    );
  });

  it('[FR-021] ignores finished exports: an empty EXPORTPENDING bucket writes nothing', async () => {
    await run();
    expect(exportQueries()).toHaveLength(1);
    expect(
      ddb
        .commandCalls(UpdateCommand)
        .filter((c) => String(c.args[0].input.Key?.SK).startsWith('EXPORT#')),
    ).toHaveLength(0);
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
  });
});

describe('[FR-029] legal-campaign', () => {
  const entry = (seq: number, material = true): LegalManifestEntry => ({
    docType: 'terms',
    seq,
    versionLabel: String(seq),
    material,
    effectiveAt: '2026-12-01T00:00:00Z',
  });
  const manifest = (...e: LegalManifestEntry[]) => ({ manifest: () => e });
  const run = (over: Partial<JobDeps> = {}) =>
    runAccountJobs({ phase: 'legal-campaign' }, deps(over));
  const buckets = campaignBuckets(TODAY);

  it('[FR-029] the baseline version and non-material versions send nothing', async () => {
    await run(manifest(entry(1), entry(2, false)));
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it('[FR-029] walks 37 INACTIVE months then PURGEDUE today .. today + 30 and completes', async () => {
    await run(manifest(entry(2)));
    const walked = ddb
      .commandCalls(QueryCommand)
      .map((c) => c.args[0].input.ExpressionAttributeValues![':pk'] as string);
    expect(walked).toEqual(buckets);
    expect(walked[0]).toBe('INACTIVE#2023-12');
    expect(walked[36]).toBe('INACTIVE#2026-12');
    expect(walked[37]).toBe('PURGEDUE#2026-12-22');
    expect(walked[67]).toBe('PURGEDUE#2027-01-21');
    expect(wmWrites().at(-1)!.UpdateExpression).toContain('REMOVE');
    expect(wmWrites().at(-1)!.ExpressionAttributeValues).toHaveProperty(':a0', TODAY.toISOString());
  });

  it('[FR-029] reaches a warned user sitting in PURGEDUE# and sends the legal email', async () => {
    queryFor('PURGEDUE#2027-01-10', gsi('PURGEDUE#2027-01-10', SUB));
    getFor(`USER#${SUB}`, 'PROFILE', { status: 'active', language: 'fr' });
    await run(manifest(entry(2)));
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({ template: 'legalMaterialUpdate', lang: 'fr' }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'account.legal.notice.sent' }),
    );
  });

  it('[FR-029] resumes from the saved bucket and cursor, and skips a completed campaign', async () => {
    ddb.on(GetCommand, { Key: { PK: 'SYS#JOBS', SK: 'legal-notice#terms#0002' } }).resolves({
      Item: {
        startedAt: TODAY.toISOString(),
        bucket: buckets[40],
        lastKey: { PK: 'k' },
        sent: 5,
        skipped: 1,
      },
    });
    await run(manifest(entry(2)));
    const calls = ddb.commandCalls(QueryCommand);
    expect(calls[0]!.args[0].input.ExpressionAttributeValues![':pk']).toBe(buckets[40]);
    expect(calls[0]!.args[0].input.ExclusiveStartKey).toEqual({ PK: 'k' });
    expect(calls).toHaveLength(buckets.length - 40);

    ddb.reset();
    ddb.on(GetCommand).resolves({ Item: { completedAt: 'x' } });
    await run(manifest(entry(2)));
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it('[FR-029] stops at the 2,000 per-run cap and saves the cursor', async () => {
    const subs = Array.from(
      { length: 50 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    ddb
      .on(QueryCommand)
      .resolves({ ...gsi('INACTIVE#2023-12', ...subs), LastEvaluatedKey: { PK: 'next' } });
    ddb.on(GetCommand).resolves({ Item: { status: 'active', language: 'en' } });
    const out = await run(manifest(entry(2)));
    expect(out[0]).toMatchObject({ stopped: 'cap', sent: 2000 });
    expect(wmWrites().at(-1)!.ExpressionAttributeValues).toMatchObject({ ':a2': 2000 });
  }, 60_000);

  it('[FR-029] a stop right after a bucket finishes saves the NEXT bucket: no second email', async () => {
    queryFor(buckets[0]!, gsi(buckets[0]!, SUB));
    getFor(`USER#${SUB}`, 'PROFILE', { status: 'active', language: 'fr' });
    let clockCalls = 0;
    // time is up as soon as the first bucket page is done
    const clock = () => (clockCalls++ < 2 ? 0 : 10_000_000);
    const first = await run({ ...manifest(entry(2)), clock, budgetMs: 1000 });
    expect(first[0]).toMatchObject({ stopped: 'budget', sent: 1 });
    expect(wmWrites().at(-1)!.ExpressionAttributeValues).toMatchObject({ ':a1': buckets[1] });
    expect(wmWrites().at(-1)!.UpdateExpression).toContain('REMOVE');
    mailer.send.mockClear();
    ddb.on(GetCommand, { Key: { PK: 'SYS#JOBS', SK: 'legal-notice#terms#0002' } }).resolves({
      Item: { startedAt: TODAY.toISOString(), bucket: buckets[1], sent: 1, skipped: 0 },
    });
    await run(manifest(entry(2)));
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('[FR-029] a user who moved bucket mid-campaign is not mailed twice (conditional marker)', async () => {
    queryFor(buckets[5]!, gsi(buckets[5]!, SUB));
    queryFor(buckets[40]!, gsi(buckets[40]!, SUB));
    getFor(`USER#${SUB}`, 'PROFILE', { status: 'active', language: 'fr' });
    const err = Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' });
    ddb.on(PutCommand).resolvesOnce({}).rejects(err);
    const out = await run(manifest(entry(2)));
    expect(mailer.send).toHaveBeenCalledTimes(1);
    expect(out[0]).toMatchObject({ sent: 1, skipped: 1 });
    const puts = ddb.commandCalls(PutCommand).map((c) => c.args[0].input);
    expect(puts[0]).toMatchObject({
      Item: { PK: `USER#${SUB}`, SK: 'LEGALNOTICE#terms#0002' },
      ConditionExpression: 'attribute_not_exists(PK)',
    });
  });

  it('[FR-029] a failed send releases the marker so the next run can retry', async () => {
    queryFor(buckets[0]!, gsi(buckets[0]!, SUB));
    getFor(`USER#${SUB}`, 'PROFILE', { status: 'active', language: 'fr' });
    mailer.send.mockResolvedValue('failed');
    await run(manifest(entry(2)));
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
  });

  it('[NFR-029] paces every examined user (sent or skipped) with the injected sleep', async () => {
    queryFor(buckets[0]!, gsi(buckets[0]!, SUB, 'b'.repeat(8), 'c'.repeat(8)));
    ddb.on(GetCommand).resolves({ Item: { status: 'suspended' } });
    const sleep = vi.fn().mockResolvedValue(undefined);
    await run({ ...manifest(entry(2)), sleep });
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledWith(350);
  });

  it('[FR-019] the legal email date uses the profile time zone and language (CL-07)', async () => {
    queryFor(buckets[0]!, gsi(buckets[0]!, SUB));
    getFor(`USER#${SUB}`, 'PROFILE', {
      status: 'active',
      language: 'en',
      timeZone: 'Pacific/Auckland',
    });
    await run(manifest({ ...entry(2), effectiveAt: '2026-12-01T20:00:00Z' }));
    // 20:00 UTC on 1 Dec is 09:00 on 2 Dec in Auckland
    const sent = mailer.send.mock.calls[0]![0] as { params: { date: string } };
    expect(sent.params.date).toContain('02 Dec 2026');
    expect(sent.params.date).toContain('09:00');
  });
});
