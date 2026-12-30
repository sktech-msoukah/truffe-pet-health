// Tests of `GET /v1/pets/{petId}/rabies-status` (009 T018, AP-61, CL-10, CL-14) [US-051] [FR-152] [FR-153] [FR-154]
// [FR-157] [NFR-010]: the Background of US-051 (Rex, born 2025-10-01, chip 2026-01-10, primary vaccination 2026-03-01
// valid until 2027-02-28) through the real router, the owner check and the date range.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { RabiesStatusSchema } from '@truffe-pet-health/shared/api/rules';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../../platform/ddb.ts';
import {
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../../platform/middleware/fixtures.test-helpers.ts';
import { setDefaultRateLimitDeps } from '../../platform/middleware/rate-limit.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../../platform/middleware/session-guard.ts';
import { resetRulesCaches, setCatalogClock } from '../../rules/catalog.ts';
import {
  PET,
  addPet,
  addVaccination,
  addVersions,
  installDb,
  makeVersion,
  newDb,
  type FakeDb,
} from '../../rules/test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import { OTHER_SUB, SUB } from '../test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const URL_OF = (petId = PET): string => `/v1/pets/${petId}/rabies-status`;
let db: FakeDb;

const call = (query?: Record<string, string>, path = URL_OF()) =>
  handler(
    jwtEvent({ method: 'GET', path, ...(query !== undefined && { queryStringParameters: query }) }),
    lambdaContext(),
  ).then(asStructured);

/** Rex of the US-051 Background, owned by the caller. */
const seedRex = (): void => {
  addVersions(db, [makeVersion('2026.1', '2026-01-01')]);
  addPet(
    db,
    PET,
    { ownerId: SUB, birthDate: '2025-10-01' },
    { type: 'microchip', date: '2026-01-10' },
  );
  addVaccination(db, PET, '01HZZZZZZZZZZZZZZZZZZZZR01', '2026-03-01', {
    validUntil: '2027-02-28',
  });
};

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  clearSessionCache();
  resetRulesCaches();
  setCatalogClock(() => 5_000_000);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-24T10:00:00.000Z'));
  process.env.MAIN_TABLE_NAME = 'main';
  setDefaultProfileReader(() =>
    Promise.resolve({
      status: 'active',
      tokensValidAfter: '1970-01-01T00:00:00.000Z',
      consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
    }),
  );
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  db = newDb();
  installDb(ddb, db);
  ddb
    .on(GetCommand, { Key: { PK: `USER#${SUB}`, SK: 'PROFILE' } })
    .resolves({ Item: { timeZone: 'Europe/Paris', language: 'en' } });
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  vi.useRealTimers();
});

describe('GET /v1/pets/{petId}/rabies-status', () => {
  it('[US-051] [FR-154] 2026-03-21 is not yet valid, valid from 2026-03-22 (21-day wait)', async () => {
    seedRex();
    const res = await call({ date: '2026-03-21' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = bodyOf(res);
    expect(RabiesStatusSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({
      petId: PET,
      date: '2026-03-21',
      status: 'not_yet_valid',
      validFrom: '2026-03-22',
      validUntil: '2027-02-28',
      rules: { version: '2026.1', selection: 'effective' },
    });
  });

  it('[US-051] [FR-152] 2026-11-28 is valid until 2027-02-28 with 92 days left, rules and legal basis', async () => {
    seedRex();
    const body = bodyOf(await call({ date: '2026-11-28' })) as {
      checks: { ruleCode: string; status: string }[];
      rules: { legalBasis: unknown[] };
    };
    expect(body).toMatchObject({ status: 'valid', validUntil: '2027-02-28', daysLeft: 92 });
    expect(body.checks.length).toBeGreaterThan(0);
    expect(body.rules.legalBasis.length).toBeGreaterThan(0);
  });

  it('[FR-152] without `date` the status is for today in the owner zone', async () => {
    seedRex();
    expect(bodyOf(await call())).toMatchObject({ date: '2026-12-24', status: 'valid' });
  });

  it('[FR-157] the chip date corrected after the vaccination changes the next read', async () => {
    seedRex();
    expect(bodyOf(await call({ date: '2026-11-28' }))).toMatchObject({ status: 'valid' });
    db.idents.set(PET, { PK: `PET#${PET}`, SK: 'IDENT', type: 'microchip', date: '2026-03-05' });
    const after = bodyOf(await call({ date: '2026-11-28' })) as {
      status: string;
      failedRule?: string;
    };
    expect(after.status).toBe('invalid');
    expect(after.failedRule).toBe('RULE-RAB-1');
  });

  it('[CL-10] [NFR-010] the French account gets French legal-basis citations', async () => {
    seedRex();
    const en = bodyOf(await call({ date: '2026-11-28' })) as {
      rules: { legalBasis: { citations: string[] }[] };
    };
    ddb
      .on(GetCommand, { Key: { PK: `USER#${SUB}`, SK: 'PROFILE' } })
      .resolves({ Item: { timeZone: 'Europe/Paris', language: 'fr' } });
    const fr = bodyOf(await call({ date: '2026-11-28' })) as typeof en;
    expect(fr.rules.legalBasis[0]?.citations[0]).not.toEqual(en.rules.legalBasis[0]?.citations[0]);
  });

  it("[CL-10] [NFR-010] another user's pet is 404, with no other detail", async () => {
    seedRex();
    db.pets.set(PET, { ...db.pets.get(PET)!, ownerId: OTHER_SUB });
    const res = await call({ date: '2026-11-28' });
    expect(res.statusCode).toBe(404);
    expect(JSON.stringify(bodyOf(res))).not.toContain('2027-02-28');
  });

  it('[SC-m7] [FR-152] an archived pet (rehomed or deceased) is still answered', async () => {
    for (const status of ['rehomed', 'deceased']) {
      seedRex();
      db.pets.set(PET, { ...db.pets.get(PET)!, status });
      const res = await call({ date: '2026-11-28' });
      expect(res.statusCode).toBe(200);
      expect(bodyOf(res)).toMatchObject({ petId: PET, status: 'valid' });
    }
  });

  it('[SC-m7] [CL-10] a pet being deleted is 404, with no other detail', async () => {
    seedRex();
    db.pets.set(PET, { ...db.pets.get(PET)!, status: 'deleting' });
    const res = await call({ date: '2026-11-28' });
    expect(res.statusCode).toBe(404);
    expect(JSON.stringify(bodyOf(res))).not.toContain('2027-02-28');
  });

  it('[CL-10] an unknown pet is 404', async () => {
    seedRex();
    expect(
      (await call({ date: '2026-11-28' }, URL_OF('01HZZZZZZZZZZZZZZZZZZZZZ99'))).statusCode,
    ).toBe(404);
  });

  it('[CL-10] a date before 2000-01-01 (1999-12-31) is 400 out_of_range', async () => {
    seedRex();
    const res = await call({ date: '1999-12-31' });
    expect(res.statusCode).toBe(400);
    expect(
      (bodyOf(res) as { details: { issues: { path: string[]; code: string }[] } }).details.issues,
    ).toContainEqual(expect.objectContaining({ path: ['query', 'date'], code: 'out_of_range' }));
  });

  it('[CL-10] a date beyond today + 5 years is 400 out_of_range; the limit itself is accepted', async () => {
    seedRex();
    expect((await call({ date: '2031-12-25' })).statusCode).toBe(400);
    expect((await call({ date: '2031-12-24' })).statusCode).toBe(200);
  });

  it('[CL-10] a malformed date or an unknown parameter is 400', async () => {
    seedRex();
    expect((await call({ date: '2026-13-01' })).statusCode).toBe(400);
    expect((await call({ date: 'tomorrow' })).statusCode).toBe(400);
    expect((await call({ extra: '1' })).statusCode).toBe(400);
  });

  it('[FR-152] without a published version the status is unknown with rules_unavailable', async () => {
    addPet(db, PET, { ownerId: SUB });
    const body = bodyOf(await call({ date: '2026-11-28' })) as {
      status: string;
      missing: string[];
    };
    expect(body.status).toBe('unknown');
    expect(body.missing).toContain('rules_unavailable');
  });
});
