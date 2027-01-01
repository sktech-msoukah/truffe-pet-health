// `GET /v1/travel/coverage` (010 CL-03) [FR-158] [FR-159] [NFR-010]
// [NFR-011]. Through the real router and platform chain; DynamoDB is the in-memory fake of the travel core tests.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access */
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { TravelCoverageSchema } from '@truffe-pet-health/shared/api/travel';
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
import { handler } from '../handler.ts';
import {
  PET,
  addPet,
  addVersions,
  installTravelDb,
  makeVersion,
  newTravelDb,
  type TravelDb,
} from '../test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeCall(handler);
const COVERAGE = '/v1/travel/coverage';
let db: TravelDb;

const WRITES = ['PutCommand', 'DeleteCommand', 'TransactWriteCommand', 'BatchWriteCommand'];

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
    .filter((c) => !JSON.stringify(c.args[0].input.Key).includes('RATE#'))
    .map(() => 'UpdateCommand')
    .concat(
      ddb
        .calls()
        .map((c) => c.args[0].constructor.name)
        .filter((n) => WRITES.includes(n)),
    );

describe('GET /v1/travel/coverage', () => {
  it('[FR-159] answers the coverage of the version of the date, cached privately 300 s', async () => {
    const res = await call('GET', COVERAGE);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, max-age=300');
    const view = TravelCoverageSchema.parse(bodyOf(res));
    expect(view.status).toBe('available');
    if (view.status === 'available') {
      expect(view.destinations.length).toBeGreaterThan(0);
      expect(view.rules.version).toBe('2026.1');
    }
    expect(writes()).toEqual([]);
  });

  it('[FR-159] nothing published gives rules_unavailable', async () => {
    db = newTravelDb();
    installTravelDb(ddb, db);
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
    resetRulesCaches();
    const res = await call('GET', COVERAGE);
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toEqual({ status: 'rules_unavailable' });
  });

  it('[FR-158] a date beyond 24 months or in the past gives 400 on query.date', async () => {
    for (const date of ['2029-01-15', '2026-11-30']) {
      const res = await call('GET', COVERAGE, { query: { date } });
      expect(res.statusCode).toBe(400);
      expect((bodyOf(res) as any).details.issues[0].path).toEqual(['query', 'date']);
    }
  });

  it('[FR-159] a malformed date gives 400', async () => {
    expect((await call('GET', COVERAGE, { query: { date: 'tomorrow' } })).statusCode).toBe(400);
  });
});
