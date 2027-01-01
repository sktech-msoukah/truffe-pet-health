// Tests of the health summary loader (011, T012) [US-059] [FR-177] [FR-179] [CL-03 to CL-06] [NFR-006] (AP-94).
// Covers the 404 guard (through `loadOwnedPet`), the reads used (GetItem PROFILE/META/IDENT, Query PASSPORT#,
// LSI2 `REC#<category>`, LSI1 `CONTACT#`), the antiparasitics/visits date ranges, and the IAM constraint F-1:
// no command targets GSI1 or GSI2 and no key starts with `IMPORT#`.
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { SummaryRequest } from '@truffe-pet-health/shared/api/reports';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { NotFoundError } from '../platform/errors.ts';
import { loadSummaryData } from './data.ts';

const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const OTHER_SUB = '7c0d1e2f-3a4b-4c5d-8e6f-0a1b2c3d4e5f';
const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const NOW = new Date('2027-01-01T09:04:00Z'); // 2027-01-01 10:04 Europe/Paris
const ALL_SECTIONS: SummaryRequest['sections'] = [
  'vaccinations',
  'antiparasitics',
  'courses',
  'visits',
  'conditions',
  'contacts',
];

type Item = Record<string, unknown>;

const ddb = mockClient(DynamoDBDocumentClient);
let meta: Item | undefined;
let profile: Item | undefined;
let ident: Item | undefined;
let passports: Item[];
let contacts: Item[];

const petMeta = (over: Item = {}): Item => ({
  PK: `PET#${PET}`,
  SK: 'META',
  ownerId: SUB,
  status: 'active',
  name: 'Rex',
  species: 'dog',
  ...over,
});

/** Queries are answered by index name and by the first key prefix used in the loader. */
const queryAnswer = (input: {
  IndexName?: string;
  ExpressionAttributeValues?: Record<string, unknown>;
}): { Items: Item[] } => {
  const values = input.ExpressionAttributeValues ?? {};
  if (input.IndexName === 'LSI1') return { Items: contacts };
  if (values[':p'] === 'PASSPORT#') return { Items: passports };
  return { Items: [] };
};

const commandsOf = <T>(cmd: new (...args: never[]) => T): { input: Record<string, unknown> }[] =>
  ddb
    .commandCalls(cmd as never)
    .map((c) => ({ input: c.args[0].input as Record<string, unknown> }));

const queries = (): { input: Record<string, unknown> }[] => commandsOf(QueryCommand);

const request = (over: Partial<SummaryRequest> = {}): SummaryRequest =>
  ({ sections: ALL_SECTIONS, ...over }) as SummaryRequest;

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  meta = petMeta();
  profile = { PK: `USER#${SUB}`, SK: 'PROFILE', timeZone: 'Europe/Paris' };
  ident = {
    PK: `PET#${PET}`,
    SK: 'IDENT',
    type: 'chip',
    number: '250269812345678',
    date: '2026-02-01',
  };
  passports = [{ PK: `PET#${PET}`, SK: 'PASSPORT#P1', number: 'FR-1234', issueDate: '2025-05-05' }];
  contacts = [
    {
      PK: `USER#${SUB}`,
      SK: 'CONTACT#C1',
      entityType: 'VetContact',
      LSI1SK: 'CONTACT#clinique du parc#C1',
      clinicName: 'Clinique du Parc',
      phone: '04 78 00 00 00',
      emergency: false,
    },
  ];
  ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
    const { SK } = input.Key;
    if (SK === 'META') return { Item: meta };
    if (SK === 'PROFILE') return { Item: profile };
    if (SK === 'IDENT') return { Item: ident };
    return { Item: undefined };
  });
  ddb.on(QueryCommand).callsFake(queryAnswer);
});

afterEach(() => {
  expectAllCommandsSafe(ddb);
});

describe('loadSummaryData - ownership (404)', () => {
  it('[FR-179] throws NotFoundError for a pet owned by another user and reads nothing else', async () => {
    meta = petMeta({ ownerId: OTHER_SUB });

    await expect(loadSummaryData(SUB, PET, request(), NOW)).rejects.toBeInstanceOf(NotFoundError);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
    expect(ddb.commandCalls(GetCommand)).toHaveLength(1);
  });

  it('throws NotFoundError for a pet in status deleting', async () => {
    meta = petMeta({ status: 'deleting' });

    await expect(loadSummaryData(SUB, PET, request(), NOW)).rejects.toBeInstanceOf(NotFoundError);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it('throws NotFoundError when the pet META does not exist', async () => {
    meta = undefined;

    await expect(loadSummaryData(SUB, PET, request(), NOW)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('reads the pet META with a strongly consistent GetItem on PET#<id>/META', async () => {
    await loadSummaryData(SUB, PET, request(), NOW);

    const metaRead = commandsOf(GetCommand).find((c) => {
      const key = c.input.Key as { SK: string };
      return key.SK === 'META';
    });
    expect(metaRead?.input).toMatchObject({
      TableName: 'main',
      Key: { PK: `PET#${PET}`, SK: 'META' },
      ConsistentRead: true,
    });
  });
});

describe('loadSummaryData - reads used', () => {
  it('reads USER#/PROFILE, PET#/IDENT with GetItem, strongly consistent', async () => {
    const out = await loadSummaryData(SUB, PET, request({ sections: ['vaccinations'] }), NOW);

    const gets = commandsOf(GetCommand).map((c) => c.input);
    expect(gets).toContainEqual(
      expect.objectContaining({
        Key: { PK: `USER#${SUB}`, SK: 'PROFILE' },
        ConsistentRead: true,
        ProjectionExpression: '#tz',
      }),
    );
    expect(gets).toContainEqual(
      expect.objectContaining({
        Key: { PK: `PET#${PET}`, SK: 'IDENT' },
        ConsistentRead: true,
      }),
    );
    expect(out.identification).toEqual({
      type: 'chip',
      number: '250269812345678',
      date: '2026-02-01',
    });
    expect(out.zone).toBe('Europe/Paris');
  });

  it('falls back to Europe/Paris when the profile has no valid time zone', async () => {
    profile = { PK: `USER#${SUB}`, SK: 'PROFILE', timeZone: 'Not/AZone' };
    const out = await loadSummaryData(SUB, PET, request({ sections: ['vaccinations'] }), NOW);

    expect(out.zone).toBe('Europe/Paris');
  });

  it('queries PASSPORT# on the base table with Limit 1', async () => {
    const out = await loadSummaryData(SUB, PET, request({ sections: ['vaccinations'] }), NOW);

    const passportQuery = queries().find(
      (q) =>
        q.input.ExpressionAttributeValues &&
        (q.input.ExpressionAttributeValues as Item)[':p'] === 'PASSPORT#',
    );
    expect(passportQuery?.input).toMatchObject({
      TableName: 'main',
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :p)',
      ExpressionAttributeValues: { ':pk': `PET#${PET}`, ':p': 'PASSPORT#' },
      Limit: 1,
      ConsistentRead: true,
    });
    expect(passportQuery?.input.IndexName).toBeUndefined();
    expect(out.passport).toEqual({
      number: 'FR-1234',
      issueDate: '2025-05-05',
      model: 'legacy-577-2013',
    });
  });

  it('queries LSI2 with REC#<category># prefix for vaccinations, courses and conditions', async () => {
    await loadSummaryData(
      SUB,
      PET,
      request({ sections: ['vaccinations', 'courses', 'conditions'] }),
      NOW,
    );

    const lsi2 = queries().filter((q) => q.input.IndexName === 'LSI2');
    const prefixes = lsi2.map((q) => (q.input.ExpressionAttributeValues as Item)[':prefix']);
    expect(prefixes.sort()).toEqual(['REC#condition#', 'REC#medication#', 'REC#vaccination#']);
    for (const q of lsi2) {
      expect(q.input).toMatchObject({
        TableName: 'main',
        KeyConditionExpression: 'PK = :pk AND begins_with(LSI2SK, :prefix)',
        ExpressionAttributeValues: { ':pk': `PET#${PET}` },
        ConsistentRead: true,
      });
    }
  });

  it('queries LSI1 with CONTACT# prefix on USER# partition only when contacts are requested', async () => {
    const withContacts = await loadSummaryData(SUB, PET, request({ sections: ['contacts'] }), NOW);
    const lsi1 = queries().filter((q) => q.input.IndexName === 'LSI1');
    expect(lsi1).toHaveLength(1);
    expect(lsi1[0]?.input).toMatchObject({
      KeyConditionExpression: 'PK = :pk AND begins_with(LSI1SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `USER#${SUB}`, ':prefix': 'CONTACT#' },
      ConsistentRead: true,
    });
    expect(withContacts.contacts).toEqual([
      expect.objectContaining({
        contactId: 'C1',
        clinicName: 'Clinique du Parc',
        emergency: false,
      }),
    ]);

    ddb.resetHistory();
    await loadSummaryData(SUB, PET, request({ sections: ['vaccinations'] }), NOW);
    expect(queries().some((q) => q.input.IndexName === 'LSI1')).toBe(false);
  });

  it('issues no record query for an unchosen section', async () => {
    await loadSummaryData(SUB, PET, request({ sections: ['contacts'] }), NOW);

    expect(queries().some((q) => q.input.IndexName === 'LSI2')).toBe(false);
  });
});

describe('loadSummaryData - date ranges on LSI2', () => {
  const lsi2ByCategory = (): Record<string, Item> => {
    const out: Record<string, Item> = {};
    for (const q of queries().filter((x) => x.input.IndexName === 'LSI2')) {
      const values = q.input.ExpressionAttributeValues as Item;
      const category = String(values[':prefix'] ?? values[':lo']).split('#')[1] ?? '';
      out[category] = q.input;
    }
    return out;
  };

  it('antiparasitics use BETWEEN from today minus 12 months to the end of the category', async () => {
    await loadSummaryData(SUB, PET, request({ sections: ['antiparasitics'] }), NOW);

    expect(lsi2ByCategory().antiparasitic).toMatchObject({
      KeyConditionExpression: 'PK = :pk AND LSI2SK BETWEEN :lo AND :hi',
      ExpressionAttributeValues: {
        ':pk': `PET#${PET}`,
        ':lo': 'REC#antiparasitic#2026-01-01',
        ':hi': 'REC#antiparasitic#9999-99-99~',
      },
    });
  });

  it('visits default to a 12-month range when no period is given', async () => {
    await loadSummaryData(SUB, PET, request({ sections: ['visits'] }), NOW);

    expect(lsi2ByCategory().visit).toMatchObject({
      KeyConditionExpression: 'PK = :pk AND LSI2SK BETWEEN :lo AND :hi',
      ExpressionAttributeValues: {
        ':lo': 'REC#visit#2026-01-01',
        ':hi': 'REC#visit#9999-99-99~',
      },
    });
  });

  it('visits honour a 3-month period', async () => {
    await loadSummaryData(SUB, PET, request({ sections: ['visits'], visitsPeriodMonths: 3 }), NOW);

    expect((lsi2ByCategory().visit?.ExpressionAttributeValues as Item)[':lo']).toBe(
      'REC#visit#2026-10-01',
    );
  });

  it('visits with period "all" use the prefix key condition (no lower bound)', async () => {
    await loadSummaryData(
      SUB,
      PET,
      request({ sections: ['visits'], visitsPeriodMonths: 'all' } as unknown as SummaryRequest),
      NOW,
    );

    expect(lsi2ByCategory().visit).toMatchObject({
      KeyConditionExpression: 'PK = :pk AND begins_with(LSI2SK, :prefix)',
      ExpressionAttributeValues: { ':prefix': 'REC#visit#' },
    });
  });
});

describe('loadSummaryData - IAM constraint F-1', () => {
  it('never targets GSI1 or GSI2 and never reads an IMPORT# key, for all sections', async () => {
    ddb.resetHistory();
    await loadSummaryData(SUB, PET, request(), NOW);

    const all = ddb.calls();
    expect(all.length).toBeGreaterThan(0);
    for (const call of all) {
      const input = call.args[0].input as Record<string, unknown>;
      expect(['GSI1', 'GSI2']).not.toContain(input.IndexName);
      expect(JSON.stringify(input)).not.toContain('IMPORT#');
    }
  });

  it('only issues GetItem and Query commands (no Scan)', async () => {
    await loadSummaryData(SUB, PET, request(), NOW);

    const names = new Set(ddb.calls().map((c) => c.args[0].constructor.name));
    expect([...names].every((n) => n === 'GetCommand' || n === 'QueryCommand')).toBe(true);
  });
});
