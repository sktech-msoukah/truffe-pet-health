// Tests of the timeline (CL-12, plan D9, A9) [FR-080] [US-030] [NFR-001] [NFR-010].
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { TimelinePageSchema, TimelineQuerySchema } from '@truffe-pet-health/shared/api/records';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetCursorKeyCache } from '../platform/cursor.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { InvalidCursorError } from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { buildRecordItem } from './repository.ts';
import { PET, SUB, setupDb } from './test-helpers.ts';
import { installTable } from './table-fake.test-helpers.ts';
import { listTimeline, timelineFingerprint } from './timeline.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const ssm = mockClient(SSMClient);
afterEach(() => expectAllCommandsSafe(ddb));

const table: PlainItem[] = [];
const id = (n: number): string => `REC${String(n).padStart(23, '0')}`;
const NOW = '2026-12-24T10:00:00.000Z';

const rec = (
  n: number,
  category: 'vaccination' | 'antiparasitic' | 'medication' | 'visit' | 'condition',
  date: string,
  attributes: Record<string, unknown>,
  petId = PET,
): PlainItem =>
  buildRecordItem({
    sub: SUB,
    petId,
    recordId: id(n),
    category,
    date,
    attributes,
    now: NOW,
  });

/** 30 records over 2024-2026: 10 vaccinations, 5 of each other category. */
function fixture(): PlainItem[] {
  const out: PlainItem[] = [];
  for (let i = 0; i < 10; i += 1) {
    const year = 2024 + (i % 3);
    out.push(
      rec(i + 1, 'vaccination', `${year}-0${(i % 9) + 1}-15`, {
        valences: ['rabies'],
        product: i % 2 === 0 ? 'Nobivac' : 'Eurican',
        vetName: 'Dr Martin',
      }),
    );
  }
  for (let i = 0; i < 5; i += 1) {
    out.push(
      rec(11 + i, 'antiparasitic', `2025-0${i + 1}-10`, {
        type: 'deworming',
        product: 'Milbemax',
        vetName: 'Dr Martin',
      }),
    );
    out.push(
      rec(16 + i, 'medication', `2025-0${i + 1}-20`, {
        medication: 'Amoxicillin',
        dosageText: '1 tablet',
        vetName: 'Dr Martin',
      }),
    );
    out.push(
      rec(21 + i, 'visit', `2026-0${i + 1}-05`, {
        visitType: 'check_up',
        reason: 'Annual',
        vetName: 'Dr Martin',
        clinic: 'Vet Center',
      }),
    );
    out.push(
      rec(26 + i, 'condition', `2024-0${i + 1}-01`, {
        name: `Allergy ${i}`,
        conditionType: 'allergy',
        vetName: 'Dr Martin',
      }),
    );
  }
  return out;
}

const query = (raw: Record<string, string> = {}) => TimelineQuerySchema.parse(raw);
const run = (raw: Record<string, string> = {}, sub = SUB, petId = PET) =>
  listTimeline({ sub, petId, query: query(raw) });
const queries = () => ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);
const idsOf = (page: { items: { recordId: string }[] }): string[] =>
  page.items.map((i) => i.recordId);

beforeEach(() => {
  ddb.reset();
  ssm.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.APP_ENV = 'dev';
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: 'a-very-secret-cursor-key' } });
  resetCursorKeyCache();
  setupDb(ddb);
  table.length = 0;
  table.push(...fixture());
  installTable(ddb, table);
});

describe('timeline plan and order (CL-12)', () => {
  it('[FR-080] no filter: one LSI1 call of limit + 1 items, newest first, no filter, response matches the contract', async () => {
    const page = await run();
    expect(page.items).toHaveLength(30);
    expect(page.nextCursor).toBeUndefined();
    const dates = page.items.map((i) => i.date);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(TimelinePageSchema.safeParse(page).success).toBe(true);
    const [only, ...others] = queries();
    expect(others).toHaveLength(0);
    expect(only).toMatchObject({
      IndexName: 'LSI1',
      ScanIndexForward: false,
      Limit: 51,
      ExpressionAttributeValues: { ':pk': `PET#${PET}`, ':lo': 'REC#', ':hi': 'REC#~' },
    });
    expect(only).not.toHaveProperty('FilterExpression');
    expect(only).not.toHaveProperty('ConsistentRead');
  });

  it('[FR-080] one category reads LSI2 with a category prefix and no filter', async () => {
    const page = await run({ categories: 'vaccination' });
    expect(page.items).toHaveLength(10);
    expect(page.items.every((i) => i.category === 'vaccination')).toBe(true);
    expect(queries()[0]).toMatchObject({
      IndexName: 'LSI2',
      ExpressionAttributeValues: { ':lo': 'REC#vaccination#', ':hi': 'REC#vaccination#~' },
    });
    expect(queries()[0]).not.toHaveProperty('FilterExpression');
  });

  it('[FR-080] several categories read LSI1 with a category filter, all five need none', async () => {
    const page = await run({ categories: 'visit,condition' });
    expect(page.items).toHaveLength(10);
    expect(new Set(page.items.map((i) => i.category))).toEqual(new Set(['visit', 'condition']));
    expect(queries()[0]).toMatchObject({
      IndexName: 'LSI1',
      FilterExpression: '#category IN (:c0, :c1)',
      Limit: 100,
    });
    ddb.resetHistory();
    await run({ categories: 'vaccination,antiparasitic,medication,visit,condition' });
    expect(queries()[0]).not.toHaveProperty('FilterExpression');
  });

  it('[FR-080] from and to are inclusive bounds of the sort key', async () => {
    const page = await run({ from: '2025-01-10', to: '2025-02-20' });
    expect(page.items.map((i) => i.date).sort()).toEqual(
      ['2025-01-10', '2025-01-20', '2025-02-10', '2025-02-15', '2025-02-20'].sort(),
    );
    expect(queries()[0]?.ExpressionAttributeValues).toMatchObject({
      ':lo': 'REC#2025-01-10',
      ':hi': 'REC#2025-02-20#~',
    });
    const one = await run({ categories: 'visit', from: '2026-03-05', to: '2026-03-05' });
    expect(one.items).toHaveLength(1);
  });

  it('[FR-080] items carry title, subtitle, origin, hasReminder, version in the account language', async () => {
    const page = await run({ categories: 'medication' });
    expect(page.items[0]).toMatchObject({
      category: 'medication',
      title: 'Amoxicillin',
      origin: 'manual',
      hasReminder: false,
      version: 1,
      updatedAt: NOW,
    });
    table.push(rec(40, 'vaccination', '2026-06-01', { valences: ['rabies'], product: 'Rabisin' }));
    table[table.length - 1]!.reminderSeriesId = 'S'.repeat(26);
    const vacc = await run({ categories: 'vaccination', q: 'rabisin' });
    expect(vacc.items).toHaveLength(1);
    expect(vacc.items[0]).toMatchObject({ title: 'Rabisin', hasReminder: true });
  });

  it('[FR-080] the read is limited to list fields (no notes, no search text, no owner)', async () => {
    await run({ q: 'martin' });
    const names = Object.values(queries()[0]!.ExpressionAttributeNames ?? {});
    expect(names).toEqual(expect.arrayContaining(['PK', 'SK', 'LSI1SK', 'LSI2SK', 'recordId']));
    for (const forbidden of ['notes', 'ownerId', 'dosageText', 'manufacturer', 'batch']) {
      expect(names).not.toContain(forbidden);
    }
  });
});

describe('timeline search (CL-12)', () => {
  it('[FR-080] [US-030] "Nobivac" in 2025 finds only the 2025 Nobivac vaccinations', async () => {
    const page = await run({ q: 'Nobivac', from: '2025-01-01', to: '2025-12-31' });
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((i) => i.title === 'Nobivac' && i.date.startsWith('2025'))).toBe(true);
    expect(queries()[0]).toMatchObject({ FilterExpression: 'contains(#searchText, :w0)' });
    expect(queries()[0]?.ExpressionAttributeValues?.[':w0']).toBe('nobivac');
  });

  it('[FR-080] every word must match, in any order', async () => {
    const both = await run({ q: 'martin nobivac' });
    expect(both.items.every((i) => i.title === 'Nobivac')).toBe(true);
    expect(both.items).toHaveLength(5);
    const none = await run({ q: 'nobivac milbemax' });
    expect(none.items).toHaveLength(0);
  });

  it('[FR-080] accents and case do not matter, in the query or in the record', async () => {
    table.push(
      rec(41, 'visit', '2026-07-01', { visitType: 'consultation', vetName: 'Dr Évelyne Müller' }),
    );
    for (const q of ['evelyne', 'ÉVELYNE', 'muller', 'Évelyne MÜLLER']) {
      const page = await run({ q });
      expect(idsOf(page), q).toEqual([id(41)]);
    }
  });

  it('[FR-080] quotes, %, * and emoji are plain text, never an expression', async () => {
    table.push(
      rec(42, 'visit', '2026-07-02', { visitType: 'other', notes: '50% off "deal" *star* 🐕' }),
    );
    for (const q of ['%', '"deal"', '*star*', '🐕']) {
      const page = await run({ q });
      expect(idsOf(page), q).toEqual([id(42)]);
      const input = queries().at(-1)!;
      expect(input.FilterExpression).toMatch(/^contains\(#searchText, :w\d\)/);
      expect(input.FilterExpression).not.toContain(q);
    }
    for (const q of ["' OR 1=1 --", '#searchText', ':w0)', 'a*']) {
      const page = await run({ q });
      expect(page.items).toHaveLength(0);
    }
  });

  it('[FR-080] an empty result is an empty page without a cursor', async () => {
    const page = await run({ q: 'zzzzzz' });
    expect(page).toEqual({ items: [] });
  });

  it('[FR-080] a pet without record answers an empty page', async () => {
    table.length = 0;
    expect(await run()).toEqual({ items: [] });
  });
});

describe('timeline paging and cursor (CL-12, A9)', () => {
  it('[NFR-010] unfiltered pages follow the cursor without gap or duplicate', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await run({ limit: '7', ...(cursor === undefined ? {} : { cursor }) });
      seen.push(...idsOf(page));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== undefined);
    expect(pages).toBe(5);
    expect(seen).toHaveLength(30);
    expect(new Set(seen).size).toBe(30);
    const ordered = [...table]
      .sort((a, b) => (String(a.LSI1SK) < String(b.LSI1SK) ? 1 : -1))
      .map((i) => String(i.recordId));
    expect(seen).toEqual(ordered);
  });

  it('[NFR-010] exactly one full page has no cursor', async () => {
    const page = await run({ limit: '30' });
    expect(page.items).toHaveLength(30);
    expect(page.nextCursor).toBeUndefined();
  });

  it('[NFR-010] [A9] a filtered page cut inside a DynamoDB page resumes after the last returned match', async () => {
    const first = await run({ q: 'martin', limit: '5' });
    expect(first.items).toHaveLength(5);
    expect(first.nextCursor).toBeDefined();
    expect(queries()).toHaveLength(1);
    expect(queries()[0]).toMatchObject({ Limit: 100 });
    const second = await run({ q: 'martin', limit: '5', cursor: first.nextCursor! });
    const expectedStart = table.find((i) => i.recordId === first.items[4]!.recordId)!;
    expect(queries()[1]?.ExclusiveStartKey).toEqual({
      PK: expectedStart.PK,
      SK: expectedStart.SK,
      LSI1SK: expectedStart.LSI1SK,
    });
    expect(idsOf(second).some((rid) => idsOf(first).includes(rid))).toBe(false);
    const all = await run({ q: 'martin', limit: '100' });
    expect(idsOf(all).slice(5, 10)).toEqual(idsOf(second));
  });

  it('[NFR-001] [A9] a filter reads at most 2 calls of 100 evaluated items per request', async () => {
    table.length = 0;
    for (let i = 0; i < 250; i += 1) {
      table.push(rec(100 + i, 'visit', '2025-01-01', { visitType: 'other', reason: `r${i}` }));
    }
    const calls: number[] = [];
    const first = await run({ q: 'nomatch' });
    calls.push(queries().length);
    expect(first.items).toEqual([]);
    expect(first.nextCursor).toBeDefined();
    expect(queries().every((q) => q.Limit === 100)).toBe(true);
    ddb.resetHistory();
    const second = await run({ q: 'nomatch', cursor: first.nextCursor! });
    calls.push(queries().length);
    expect(second.items).toEqual([]);
    expect(second.nextCursor).toBeUndefined();
    expect(calls).toEqual([2, 1]);
  });

  it('[FR-080] the cursor of a category filter pages inside LSI2', async () => {
    const first = await run({ categories: 'vaccination', limit: '4' });
    expect(first.nextCursor).toBeDefined();
    const second = await run({ categories: 'vaccination', limit: '4', cursor: first.nextCursor! });
    const startKey = queries().at(-1)!.ExclusiveStartKey!;
    expect(Object.keys(startKey).sort()).toEqual(['LSI2SK', 'PK', 'SK']);
    expect(second.items).toHaveLength(4);
  });

  it('[NFR-010] a tampered cursor is INVALID_CURSOR', async () => {
    const { nextCursor } = await run({ limit: '5' });
    const [payload, signature] = nextCursor!.split('.');
    const forged = Buffer.from(
      JSON.stringify({ v: 1, q: 'x', k: { PK: `PET#${PET}`, SK: 'REC#x', LSI1SK: 'REC#z' } }),
    ).toString('base64url');
    for (const bad of [
      `${payload}.${signature!.slice(0, -2)}AA`,
      `${forged}.${signature}`,
      'not-a-cursor',
      `${payload}`,
      `${payload}.${signature}.extra`,
    ]) {
      await expect(run({ cursor: bad })).rejects.toBeInstanceOf(InvalidCursorError);
    }
  });

  it('[NFR-010] a cursor does not work with other filters, another pet or another caller', async () => {
    const { nextCursor } = await run({ q: 'martin', limit: '3' });
    expect(nextCursor).toBeDefined();
    await expect(run({ q: 'nobivac', cursor: nextCursor! })).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
    await expect(
      run({ q: 'martin', from: '2020-01-01', cursor: nextCursor! }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
    await expect(
      run({ q: 'martin', categories: 'visit', cursor: nextCursor! }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
    await expect(
      run({ q: 'martin', cursor: nextCursor! }, 'other-sub-0000'),
    ).rejects.toBeInstanceOf(InvalidCursorError);
    await expect(
      run({ q: 'martin', cursor: nextCursor! }, SUB, '01JDX5K8Q2N3V4W5X6Y7Z8A9ZZ'),
    ).rejects.toBeInstanceOf(InvalidCursorError);
    // the same filters, written differently, are the same query (normalised q, any category order)
    await expect(run({ q: '  MARTIN ', limit: '3', cursor: nextCursor! })).resolves.toBeDefined();
  });

  it('[NFR-021] the fingerprint holds the normalised query and no limit', () => {
    const a = timelineFingerprint(SUB, PET, query({ q: 'Évelyne', categories: 'visit,condition' }));
    const b = timelineFingerprint(
      SUB,
      PET,
      query({ q: 'evelyne', categories: 'condition,visit', limit: '10' }),
    );
    expect(a).toBe(b);
  });
});
