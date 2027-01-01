// `POST /v1/travel-checks` (010 CL-25, CL-27) [FR-158] [FR-165] [NFR-010]
// [NFR-011]. Through the real router and platform chain; DynamoDB is the in-memory fake of the travel core tests.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access */
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { TravelCheckResultSchema } from '@truffe-pet-health/shared/api/travel';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SUB as CALLER,
  makeCall,
  setupRouterTest,
  teardownRouterTest,
} from '../../imports/routes/test-helpers.ts';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { resetRulesCaches } from '../../rules/catalog.ts';
import { setRulesClock } from '../../rules/common.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { captureLogs } from '../plan-test-helpers.ts';
import { handler } from '../handler.ts';
import {
  PET,
  addPet,
  addTreatment,
  addVersions,
  installTravelDb,
  makeVersion,
  newTravelDb,
  type TravelDb,
} from '../test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeCall(handler);
const CHECKS = '/v1/travel-checks';
let db: TravelDb;

const WRITES = ['PutCommand', 'DeleteCommand', 'TransactWriteCommand', 'BatchWriteCommand'];
const IRELAND = {
  petIds: [PET],
  origin: 'FR',
  destination: 'IE',
  entryDate: '2026-12-20',
  entryTime: '10:00',
  returnDate: null,
};

beforeEach(() => {
  ddb.reset();
  setupRouterTest();
  resetRulesCaches();
  setRulesClock(() => new Date('2026-12-01T10:00:00Z'));
  db = newTravelDb();
  installTravelDb(ddb, db);
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  addVersions(db, [makeVersion('2026.1', '2026-04-22')]);
  addPet(db, PET, { ownerId: CALLER });
  db.vaccinations.set(PET, [
    {
      recordId: 'r1',
      date: '2026-05-01',
      isRabies: true,
      validFrom: '2026-05-22',
      validUntil: '2027-06-01',
    },
  ]);
  db.passports.set(PET, { SK: 'PASSPORT#p1', number: 'X', issueDate: '2026-05-10' });
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setRulesClock(undefined);
  resetRulesCaches();
  teardownRouterTest();
});

const writes = (): string[] =>
  ddb
    .commandCalls(UpdateCommand)
    .filter((c) => !/RATE#|METRICS#/.test(JSON.stringify(c.args[0].input.Key)))
    .map(() => 'UpdateCommand')
    .concat(
      ddb
        .calls()
        .map((c) => c.args[0].constructor.name)
        .filter((n) => WRITES.includes(n)),
    );

describe('POST /v1/travel-checks', () => {
  it('[FR-165] a quick check answers the result with no-store and writes nothing', async () => {
    addTreatment(db, PET, '2026-12-19', '10:00', { administeredBy: 'vet' });
    const res = await call('POST', CHECKS, { body: IRELAND });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const view = TravelCheckResultSchema.parse(bodyOf(res));
    expect(view.entry?.zone).toBe('Europe/Dublin');
    expect(writes()).toEqual([]);
  });

  it('[FR-206] [CL-12] a successful quick check adds one travelChecks#quick counter, a failed one none', async () => {
    addTreatment(db, PET, '2026-12-19', '10:00', { administeredBy: 'vet' });
    expect((await call('POST', CHECKS, { body: IRELAND })).statusCode).toBe(200);
    const counters = () =>
      ddb
        .commandCalls(UpdateCommand)
        .map((c) => c.args[0].input)
        .filter((i) => JSON.stringify(i.Key).includes('METRICS#'));
    expect(counters()).toHaveLength(1);
    expect(counters()[0]?.Key?.PK).toMatch(/^METRICS#\d{4}-\d{2}$/);
    expect(counters()[0]?.Key?.SK).toBe('travelChecks#quick');
    await call('POST', CHECKS, { body: { ...IRELAND, petIds: ['01HZZZZZZZZZZZZZZZZZZZZZ99'] } });
    expect(counters()).toHaveLength(1);
  });

  it('[FR-206] [NFR-011] [CL-12] a failing counter write never changes the 200 answer', async () => {
    addTreatment(db, PET, '2026-12-19', '10:00', { administeredBy: 'vet' });
    ddb
      .on(UpdateCommand)
      .callsFake((input: { Key?: { PK?: string } }) =>
        input.Key?.PK?.startsWith('METRICS#')
          ? Promise.reject(new Error('ProvisionedThroughputExceeded'))
          : Promise.resolve({ Attributes: { count: 1 } }),
      );
    const res = await call('POST', CHECKS, { body: IRELAND });
    expect(res.statusCode).toBe(200);
    expect(TravelCheckResultSchema.parse(bodyOf(res)).entry?.zone).toBe('Europe/Dublin');
  });

  it('[NFR-014] [SC-m5] [SC-m9] a check and a failed check log codes only: no pet name, no date, no rule text', async () => {
    addPet(db, '01HZZZZZZZZZZZZZZZZZZZZZ55', { ownerId: CALLER, name: 'Rex-Secret-Name' });
    const logs = await captureLogs();
    addTreatment(db, PET, '2026-12-19', '10:00', { administeredBy: 'vet' });
    expect((await call('POST', CHECKS, { body: IRELAND })).statusCode).toBe(200);
    expect(
      (
        await call('POST', CHECKS, {
          body: { ...IRELAND, petIds: ['01HZZZZZZZZZZZZZZZZZZZZZ99'] },
        })
      ).statusCode,
    ).toBe(404);
    const failed = logs.lines.find((l) => l.includes('TravelCheckFailed'));
    expect(failed).toContain('pet_unavailable');
    expect(failed).toContain('quick_check');
    logs.expectClean('Rex-Secret-Name', '2026-12-20', '2026-12-19');
  });

  it('[FR-165] another user pet gives 404 and writes nothing', async () => {
    const res = await call('POST', CHECKS, {
      body: { ...IRELAND, petIds: ['01HZZZZZZZZZZZZZZZZZZZZZ99'] },
    });
    expect(res.statusCode).toBe(404);
    expect(writes()).toEqual([]);
  });

  it('[NFR-010] a pet owned by someone else is a 404', async () => {
    addPet(db, '01HZZZZZZZZZZZZZZZZZZZZZ77', { ownerId: 'someone-else' });
    const res = await call('POST', CHECKS, {
      body: { ...IRELAND, petIds: ['01HZZZZZZZZZZZZZZZZZZZZZ77'] },
    });
    expect(res.statusCode).toBe(404);
  });

  it('[FR-158] a dog to Ireland without a time gives entry_time_required', async () => {
    const res = await call('POST', CHECKS, { body: { ...IRELAND, entryTime: null } });
    expect(res.statusCode).toBe(400);
    expect((bodyOf(res) as any).details.issues).toEqual([
      { path: ['body', 'entryTime'], code: 'entry_time_required' },
    ]);
  });

  it('[FR-158] a nonexistent local time gives nonexistent_local_time', async () => {
    const res = await call('POST', CHECKS, {
      body: { ...IRELAND, entryDate: '2027-03-28', entryTime: '01:30' },
    });
    expect(res.statusCode).toBe(400);
    expect((bodyOf(res) as any).details.issues[0].code).toBe('nonexistent_local_time');
  });

  it('[FR-158] 11 pets are refused', async () => {
    const ids = Array.from(
      { length: 11 },
      (_, i) => `01HZZZZZZZZZZZZZZZZZZZZZ${String(i).padStart(2, '0')}`,
    );
    const res = await call('POST', CHECKS, { body: { ...IRELAND, petIds: ids } });
    expect(res.statusCode).toBe(400);
  });

  it('[FR-158] an entry beyond 24 months is refused', async () => {
    const res = await call('POST', CHECKS, { body: { ...IRELAND, entryDate: '2029-01-15' } });
    expect(res.statusCode).toBe(400);
    expect((bodyOf(res) as any).details.issues[0]).toMatchObject({
      path: ['body', 'entryDate'],
      code: 'out_of_range',
    });
  });

  it('[FR-158] an entry in the past is refused', async () => {
    const res = await call('POST', CHECKS, { body: { ...IRELAND, entryDate: '2026-11-30' } });
    expect(res.statusCode).toBe(400);
    expect((bodyOf(res) as any).details.issues[0].code).toBe('date_in_past');
  });

  it('[NFR-011] over 60 checks per hour: 429 with Retry-After, nothing evaluated', async () => {
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => ({
      Attributes: { count: input.Key.PK.includes('travel-check-sub') ? 61 : 1 },
    }));
    const res = await call('POST', CHECKS, { body: IRELAND });
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(db.queries).toEqual([]);
  });
});
