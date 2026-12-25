// Tests of the entry materialiser [FR-098] [FR-099] [FR-101] [FR-104] [NFR-006] [NFR-023] [NFR-034]
// (CL-07, CL-18, CL-21; data-model 2.3, 5.1, 5.3, F-01, F-08).
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setTransactSleep } from '../pets/common.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { NOW, OTHER_SUB, PET, SERIES, SUB } from '../reminders/test-helpers.ts';
import {
  batchWrite,
  buildDigestEntry,
  buildEntryItems,
  cancelDigestEntries,
  cancelEntries,
  nextMondayOnOrAfter,
  readPlanningProfile,
  replaceEntries,
  replanUser,
  writeDigestEntry,
  writeEntries,
  type EntryItem,
} from './materialise.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const PROFILE = { timeZone: 'Europe/Paris', sendTime: '09:00' };
const REF = { petId: PET, seriesId: SERIES, seq: 1 };
const prefix = `NE#${PET}#${SERIES}#000001#`;

const entries = (over: Record<string, unknown> = {}): EntryItem[] =>
  buildEntryItems({
    sub: SUB,
    ...REF,
    occurrence: { dueDate: '2026-12-31' },
    leadDays: [7, 0],
    channels: ['inapp', 'email'],
    profile: PROFILE,
    now: NOW,
    ...over,
  });

const batches = () =>
  ddb.commandCalls(BatchWriteCommand).map((c) => c.args[0].input.RequestItems!.main!);
const allRequests = () => batches().flat();

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  setTransactSleep(() => Promise.resolve());
  ddb.on(BatchWriteCommand).resolves({});
  ddb.on(QueryCommand).resolves({ Items: [] });
  ddb.on(UpdateCommand).resolves({});
  ddb.on(PutCommand).resolves({});
});

describe('readPlanningProfile', () => {
  it('[FR-101] reads the zone and the send time consistently', async () => {
    ddb
      .on(GetCommand)
      .resolves({ Item: { timeZone: 'Europe/Dublin', notify: { sendTime: '07:30' } } });
    await expect(readPlanningProfile(SUB)).resolves.toEqual({
      timeZone: 'Europe/Dublin',
      sendTime: '07:30',
    });
    const input = ddb.commandCalls(GetCommand)[0]!.args[0].input;
    expect(input.ConsistentRead).toBe(true);
    expect(input.ExpressionAttributeNames).toEqual({ '#tz': 'timeZone', '#notify': 'notify' });
  });

  it('[FR-101] falls back to Europe/Paris and 09:00 on a missing or invalid value', async () => {
    ddb
      .on(GetCommand)
      .resolves({ Item: { timeZone: 'Mars/Olympus', notify: { sendTime: '25:99' } } });
    await expect(readPlanningProfile(SUB)).resolves.toEqual(PROFILE);
    ddb.on(GetCommand).resolves({});
    await expect(readPlanningProfile(SUB)).resolves.toEqual(PROFILE);
  });
});

describe('buildEntryItems', () => {
  it('[FR-101] one entry per lead and follow-up, with the keys of data-model 2.3', () => {
    const items = entries();
    // Lead 7 (2026-12-24 09:00 Paris = 08:00Z) is before the current slot and is dropped, not moved.
    expect(items.map((i) => i.SK)).toEqual([`${prefix}L000`, `${prefix}F001`, `${prefix}F007`]);
    expect(items[0]).toMatchObject({
      PK: `USER#${SUB}`,
      entityType: 'NotificationEntry',
      kind: 'reminder',
      status: 'pending',
      petId: PET,
      occurrenceId: `${PET}.${SERIES}.000001`,
      localDate: '2026-12-31',
      sendAtUtc: '2026-12-31T08:00:00.000Z',
      slot: '2026-12-31T08:00',
      computedWith: PROFILE,
      attempts: 0,
      version: 1,
      GSI2SK: `${SUB}#${prefix}L000`,
    });
    expect(items[0]!.GSI2PK).toMatch(/^SLOT#2026-12-31T08:00#[0-3]$/);
    expect(items[0]!.channels).toEqual(new Set(['inapp', 'email']));
    expect(items[1]).toMatchObject({ kind: 'followup', localDate: '2027-01-01' });
  });

  it('[FR-107] sets the TTL to the send instant plus 30 days', () => {
    expect(entries()[0]!.expiresAt).toBe(Date.parse('2026-12-31T08:00:00Z') / 1000 + 30 * 86_400);
  });

  it('[FR-101] [NFR-023] a timed lead 0 uses the due time and a gap moves forward (02:30 -> 03:30 CEST)', () => {
    const [entry] = entries({
      occurrence: { dueDate: '2027-03-28', dueTime: '02:30' },
      leadDays: [0],
    });
    expect(entry).toMatchObject({ localTime: '02:30', sendAtUtc: '2027-03-28T01:30:00.000Z' });
  });

  it('[FR-094] a snooze plans the wake-up S001 and no entry before it', () => {
    const items = entries({
      occurrence: { dueDate: '2026-12-31', snoozedUntil: '2027-01-03' },
      leadDays: [7, 1, 0],
    });
    expect(items.map((i) => String(i.SK).slice(prefix.length))).toEqual(['S001', 'F007']);
    expect(items.find((i) => String(i.SK).endsWith('S001'))).toMatchObject({
      kind: 'snooze',
      localDate: '2027-01-03',
    });
  });
});

describe('batchWrite and writeEntries', () => {
  it('[NFR-034] writes 30 entries in two BatchWriteItem requests of at most 25', async () => {
    const one = entries()[0]!;
    const many = Array.from({ length: 30 }, (_, i) => ({ ...one, SK: `${prefix}X${i}` }));
    await expect(writeEntries(many)).resolves.toBe(30);
    expect(batches().map((b) => b.length)).toEqual([25, 5]);
  });

  it('writes nothing for an empty plan', async () => {
    await expect(writeEntries([])).resolves.toBe(0);
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(0);
  });

  it('[NFR-034] retries the unprocessed items', async () => {
    const unprocessed = [{ PutRequest: { Item: { PK: 'a', SK: 'b' } } }];
    ddb
      .on(BatchWriteCommand)
      .resolvesOnce({ UnprocessedItems: { main: unprocessed } })
      .resolves({});
    await batchWrite([{ PutRequest: { Item: { PK: 'a', SK: 'b' } } }]);
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(2);
  });

  it('answers 503 when items stay unprocessed after 5 attempts', async () => {
    const unprocessed = [{ PutRequest: { Item: { PK: 'a', SK: 'b' } } }];
    ddb.on(BatchWriteCommand).resolves({ UnprocessedItems: { main: unprocessed } });
    await expect(batchWrite(unprocessed)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(5);
  });
});

describe('replaceEntries', () => {
  const existing = (over: Record<string, unknown>) => ({
    PK: `USER#${SUB}`,
    ...over,
  });

  it('[FR-098] deletes the pending entries the plan dropped and puts the new ones', async () => {
    const plan = entries();
    ddb.on(QueryCommand).resolves({
      Items: [existing({ SK: `${prefix}L001`, slot: '2026-12-30T08:00', localDate: '2026-12-30' })],
    });
    const result = await replaceEntries(SUB, REF, plan);
    expect(result).toEqual({ written: 3, deleted: 1, unchanged: 0 });
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.FilterExpression).toBe('#status = :pending');
    expect(q.ExpressionAttributeValues![':prefix']).toBe(prefix);
    expect(allRequests().filter((r) => r.DeleteRequest !== undefined)).toEqual([
      { DeleteRequest: { Key: { PK: `USER#${SUB}`, SK: `${prefix}L001` } } },
    ]);
  });

  it('[FR-098] leaves an unchanged pending entry alone (a changed GSI2 key costs two index writes)', async () => {
    const plan = entries();
    const first = plan[0]!;
    ddb.on(QueryCommand).resolves({
      Items: [
        existing({
          SK: first.SK,
          slot: first.slot,
          channels: first.channels,
          localDate: first.localDate,
          computedWith: first.computedWith,
        }),
      ],
    });
    const result = await replaceEntries(SUB, REF, plan);
    expect(result).toEqual({ written: 2, deleted: 0, unchanged: 1 });
  });

  it('[FR-098] an empty plan (closed occurrence) deletes every pending entry', async () => {
    ddb
      .on(QueryCommand)
      .resolves({ Items: [existing({ SK: `${prefix}L000` }), existing({ SK: `${prefix}F001` })] });
    await expect(replaceEntries(SUB, REF, [])).resolves.toMatchObject({ written: 0, deleted: 2 });
  });
});

describe('cancelEntries', () => {
  const found = (...sk: string[]) => ({ Items: sk.map((SK) => ({ PK: `USER#${SUB}`, SK })) });

  it('[FR-097] deletes every entry of a series by the SK prefix, without a Scan', async () => {
    ddb.on(QueryCommand).resolves(found(`${prefix}L000`, `${prefix}F001`));
    await expect(cancelEntries(SUB, { petId: PET, seriesId: SERIES })).resolves.toBe(2);
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.ExpressionAttributeValues![':prefix']).toBe(`NE#${PET}#${SERIES}#`);
    expect(q.FilterExpression).toBeUndefined();
    expect(allRequests()).toHaveLength(2);
  });

  it('[FR-099] a pet scope uses the pet prefix', async () => {
    await cancelEntries(SUB, { petId: PET });
    expect(
      ddb.commandCalls(QueryCommand)[0]!.args[0].input.ExpressionAttributeValues![':prefix'],
    ).toBe(`NE#${PET}#`);
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(0);
  });

  it('[FR-093] an occurrence scope with pendingOnly keeps the terminal entries', async () => {
    await cancelEntries(SUB, { petId: PET, seriesId: SERIES, seq: 1 }, { pendingOnly: true });
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.ExpressionAttributeValues![':prefix']).toBe(prefix);
    expect(q.FilterExpression).toBe('#status = :pending');
  });

  it('[FR-096] fromSeq keeps the entries before the split', async () => {
    ddb
      .on(QueryCommand)
      .resolves(
        found(
          `NE#${PET}#${SERIES}#000002#L000`,
          `NE#${PET}#${SERIES}#000003#L000`,
          `NE#${PET}#${SERIES}#000004#F001`,
        ),
      );
    await expect(cancelEntries(SUB, { petId: PET, seriesId: SERIES, fromSeq: 3 })).resolves.toBe(2);
  });

  it('[NFR-034] is safe to re-run: a second call finds nothing and writes nothing', async () => {
    await cancelEntries(SUB, { petId: PET, seriesId: SERIES });
    await cancelEntries(SUB, { petId: PET, seriesId: SERIES });
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(0);
  });
});

describe('digest entry', () => {
  it('[FR-104] nextMondayOnOrAfter', () => {
    expect(nextMondayOnOrAfter('2026-12-21')).toBe('2026-12-21'); // Monday
    expect(nextMondayOnOrAfter('2026-12-24')).toBe('2026-12-28'); // Thursday
    expect(nextMondayOnOrAfter('2026-12-27')).toBe('2026-12-28'); // Sunday
  });

  it('[FR-104] plans the next Monday at the send time, email only', () => {
    const item = buildDigestEntry({ sub: SUB, profile: PROFILE, now: NOW });
    expect(item).toMatchObject({
      SK: 'NE#DIGEST#2026-12-28',
      kind: 'digest',
      status: 'pending',
      channels: new Set(['email']),
      slot: '2026-12-28T08:00',
      localDate: '2026-12-28',
    });
    expect(item.GSI2SK).toBe(`${SUB}#NE#DIGEST#2026-12-28`);
  });

  it('[FR-104] a Monday whose send time has passed moves to the following Monday', () => {
    const mondayNoon = new Date('2026-12-28T12:00:00Z');
    expect(buildDigestEntry({ sub: SUB, profile: PROFILE, now: mondayNoon }).SK).toBe(
      'NE#DIGEST#2027-01-04',
    );
  });

  it('[FR-104] after processing a Monday, the next one is planned', () => {
    const item = buildDigestEntry({
      sub: SUB,
      profile: PROFILE,
      now: NOW,
      afterMonday: '2026-12-28',
    });
    expect(item.SK).toBe('NE#DIGEST#2027-01-04');
  });

  it('[NFR-034] writeDigestEntry is create-if-absent and answers false on a replay', async () => {
    const item = buildDigestEntry({ sub: SUB, profile: PROFILE, now: NOW });
    await expect(writeDigestEntry(item)).resolves.toBe(true);
    expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.ConditionExpression).toBe(
      'attribute_not_exists(PK)',
    );
    ddb
      .on(PutCommand)
      .rejects(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }));
    await expect(writeDigestEntry(item)).resolves.toBe(false);
    ddb.on(PutCommand).rejects(new Error('boom'));
    await expect(writeDigestEntry(item)).rejects.toThrow('boom');
  });

  it('[FR-104] cancelDigestEntries deletes the pending digest entries', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ PK: `USER#${SUB}`, SK: 'NE#DIGEST#2026-12-28' }] });
    await expect(cancelDigestEntries(SUB)).resolves.toBe(1);
    expect(
      ddb.commandCalls(QueryCommand)[0]!.args[0].input.ExpressionAttributeValues![':prefix'],
    ).toBe('NE#DIGEST#');
  });
});

describe('replanUser (AP-21, 5.3)', () => {
  const entry = (SK: string, over: Record<string, unknown> = {}) => ({
    SK,
    slot: '2026-12-31T08:00',
    localDate: '2026-12-31',
    computedWith: { timeZone: 'Europe/Paris', sendTime: '09:00' },
    ...over,
  });

  beforeEach(() => {
    // Zone changed to Dublin and send time 07:30: 2026-12-31 07:30 Dublin = 07:30Z.
    ddb
      .on(GetCommand)
      .resolves({ Item: { timeZone: 'Europe/Dublin', notify: { sendTime: '07:30' } } });
  });

  it('[FR-101] [US-008] moves an entry to its new slot, guarded by status and the planned slot', async () => {
    ddb.on(QueryCommand).resolves({ Items: [entry(`${prefix}L000`)] });
    await expect(replanUser(SUB, NOW)).resolves.toEqual({
      moved: 1,
      tooLate: 0,
      unchanged: 0,
      remaining: 0,
    });
    const u = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(u.ConditionExpression).toBe('#status = :pending AND #slot = :slot');
    expect(u.ExpressionAttributeValues).toMatchObject({
      ':slot': '2026-12-31T08:00',
      ':newSlot': '2026-12-31T07:30',
      ':sendAt': '2026-12-31T07:30:00.000Z',
      ':cw': { timeZone: 'Europe/Dublin', sendTime: '07:30' },
    });
    expect(u.ExpressionAttributeValues![':g2sk']).toBe(`${SUB}#${prefix}L000`);
    expect(u.UpdateExpression).toContain('REMOVE retrySlot');
  });

  it('[FR-107] an entry whose new slot is already past is skipped TOO_LATE and leaves GSI2', async () => {
    ddb.on(QueryCommand).resolves({ Items: [entry(`${prefix}L000`, { localDate: '2026-12-24' })] });
    await expect(replanUser(SUB, NOW)).resolves.toMatchObject({ tooLate: 1, moved: 0 });
    const u = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(u.UpdateExpression).toContain('REMOVE GSI2PK, GSI2SK');
    expect(u.ExpressionAttributeValues).toMatchObject({
      ':reason': 'TOO_LATE',
      ':skipped': 'skipped',
    });
  });

  it('[FR-101] an entry planned with the current profile is not rewritten', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [
        entry(`${prefix}L000`, {
          slot: '2026-12-31T07:30',
          computedWith: { timeZone: 'Europe/Dublin', sendTime: '07:30' },
        }),
      ],
    });
    await expect(replanUser(SUB, NOW)).resolves.toMatchObject({ unchanged: 1, moved: 0 });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-101] a timed lead 0 keeps its due time (localTime)', async () => {
    ddb.on(QueryCommand).resolves({ Items: [entry(`${prefix}L000`, { localTime: '10:15' })] });
    await replanUser(SUB, NOW);
    expect(
      ddb.commandCalls(UpdateCommand)[0]!.args[0].input.ExpressionAttributeValues![':sendAt'],
    ).toBe('2026-12-31T10:15:00.000Z');
  });

  it('[F-08] an entry the sender or another re-plan already moved is left alone', async () => {
    ddb.on(QueryCommand).resolves({ Items: [entry(`${prefix}L000`)] });
    ddb
      .on(UpdateCommand)
      .rejects(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }));
    await expect(replanUser(SUB, NOW)).resolves.toMatchObject({ unchanged: 1, moved: 0 });
  });

  it('[R-1] handles the nearest send time first and reports what the budget did not reach', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [
        entry(`${prefix}F007`, { localDate: '2027-01-07' }),
        entry(`${prefix}L000`),
        entry(`${prefix}F001`, { localDate: '2027-01-01' }),
      ],
    });
    const result = await replanUser(SUB, NOW, { budgetMs: -1 });
    expect(result.remaining).toBe(3);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
    ddb.on(UpdateCommand).resolves({});
    await replanUser(SUB, NOW);
    expect(
      ddb.commandCalls(UpdateCommand).map((c) => (c.args[0].input.Key as { SK: string }).SK),
    ).toEqual([`${prefix}L000`, `${prefix}F001`, `${prefix}F007`]);
  });

  it('only queries the user partition NE# prefix', async () => {
    await replanUser(OTHER_SUB, NOW);
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.ExpressionAttributeValues).toMatchObject({
      ':pk': `USER#${OTHER_SUB}`,
      ':prefix': 'NE#',
    });
  });
});

describe('[FR-076] [FR-071] series kinds (CL-09, CL-10)', () => {
  const plan = (seriesKind?: 'reminder' | 'appointment'): string[] =>
    buildEntryItems({
      sub: SUB,
      ...REF,
      occurrence: { dueDate: '2026-12-30', dueTime: '10:00' },
      leadDays: [1, 0],
      channels: ['inapp'],
      profile: PROFILE,
      now: NOW,
      ...(seriesKind === undefined ? {} : { seriesKind }),
    }).map((e) => e.SK.slice(e.SK.lastIndexOf('#') + 1));

  it('[FR-076] an appointment gets its leads and no F1/F7 follow-ups', () => {
    expect(plan('appointment')).toEqual(['L001', 'L000']);
  });

  it('[FR-098] a plain reminder keeps its follow-ups', () => {
    expect(plan()).toEqual(['L001', 'L000', 'F001', 'F007']);
    expect(plan('reminder')).toEqual(['L001', 'L000', 'F001', 'F007']);
  });
});
