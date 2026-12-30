// `GET /v1/public/rules` (009 CL-15) [US-055] [FR-168] [FR-170] [NFR-021] [NFR-011].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- untyped mock bodies */
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { PublicRulesSchema } from '@truffe-pet-health/shared/api/rules';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  SECRET_NAME,
  SECRET_SUB,
  addVersions,
  contentVerified,
  installDb,
  makeDraft,
  makePublished,
  makePublicCall,
  newDb,
  setupRulesTest,
  teardownRulesTest,
  type FakeDb,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const get = makePublicCall(handler);
const PATH = '/v1/public/rules';
let db: FakeDb;

beforeEach(() => {
  ddb.reset();
  setupRulesTest();
  db = newDb();
  installDb(ddb, db);
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRulesTest();
});

const verified = contentVerified('2026-10-01', { 'RULE-ECH-1': '2025-06-01' });

describe('GET /v1/public/rules', () => {
  it('[FR-168] nothing published: 200 not_published, cached 300 s', async () => {
    const res = await get(PATH);
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toEqual({ status: 'not_published', packId: 'eu-internal' });
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.headers['content-type']).toBe('application/json');
  });

  it('[FR-168] [US-055] the version in force and the next scheduled one, in French by default', async () => {
    addVersions(db, [
      makePublished('2026.1', '2026-04-22', verified),
      makePublished('2027.1', '2027-06-01', verified),
    ]);
    const res = await get(PATH);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    const body = PublicRulesSchema.parse(bodyOf(res));
    expect(body).toMatchObject({ status: 'published', lang: 'fr' });
    if (body.status !== 'published') throw new Error('expected published');
    expect(body.current).toMatchObject({ version: '2026.1', effectiveFrom: '2026-04-22' });
    expect(body.current.rules).toHaveLength(12);
    expect(body.upcoming).toMatchObject({ version: '2027.1', effectiveFrom: '2027-06-01' });
    const rab3 = body.current.rules.find((r) => r.ruleCode === 'RULE-RAB-3');
    expect(rab3?.params).toContainEqual({ key: 'waitingDays', value: 21 });
    expect(rab3?.legalBasis.length).toBeGreaterThan(0);
    expect(body.current.coverage.destinations.length).toBeGreaterThan(0);
  });

  it('[FR-168] [NFR-023] ?lang=en returns the English texts, an unknown language is a 400', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)]);
    const fr: any = bodyOf(await get(PATH, { lang: 'fr' }));
    const en: any = bodyOf(await get(PATH, { lang: 'en' }));
    expect(en.lang).toBe('en');
    const title = (b: any) => b.current.rules.find((r: any) => r.ruleCode === 'RULE-RAB-3').title;
    expect(title(en)).toBe('Waiting period of a primary vaccination');
    expect(title(fr)).toBe('Délai avant validité de la primovaccination');
    const bad = await get(PATH, { lang: 'de' });
    expect(bad.statusCode).toBe(400);
  });

  it('[FR-168] [FR-200] a draft is never public: not in the payload, its item never read', async () => {
    const draft = makeDraft('2027.2', verified);
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)], {
      draft: draft.pointer,
      usedVersions: ['2026.1', '2027.2'],
    });
    db.versions.set(String(draft.item.SK), draft.item);
    const res = await get(PATH);
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('2027.2');
    expect((bodyOf(res) as any).upcoming).toBeUndefined();
    expect(db.versionReads.map((r) => r.sk)).not.toContain(String(draft.item.SK));
  });

  it('[FR-203] [NFR-021] no editor name, sub or "by" field in the public payload (content and re-verification)', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)], {
      verification: {
        '2026.1': {
          'RULE-ECH-1': {
            date: '2026-12-01',
            by: SECRET_SUB,
            byName: SECRET_NAME,
            source: 'EUR-Lex check',
            at: '2026-12-01T08:00:00.000Z',
          },
        },
      },
    });
    const res = await get(PATH);
    const raw = res.body ?? '';
    for (const secret of [SECRET_NAME, SECRET_SUB, 'Staff Secret Name', 'staff-sub-secret']) {
      expect(raw).not.toContain(secret);
    }
    expect(raw).not.toMatch(/"(by|byName|publishedBy|publishedByName|createdBy|updatedBy)"/);
    // the re-verification date is public (dates, not names)
    const ech = (bodyOf(res) as any).current.rules.find((r: any) => r.ruleCode === 'RULE-ECH-1');
    expect(ech.lastVerifiedOn).toBe('2026-12-01');
    expect(ech.stale).toBeUndefined();
  });

  it('[FR-170] a rule not verified for more than 12 months is flagged stale, the others are not', async () => {
    addVersions(db, [
      makePublished(
        '2026.1',
        '2026-04-22',
        contentVerified('2026-10-01', {
          'RULE-ECH-1': '2025-06-01',
          'RULE-RAB-3': '2025-12-26', // exactly 12 months: not stale
          'RULE-NB-1': null, // no date: stale
        }),
      ),
    ]);
    const body: any = bodyOf(await get(PATH));
    const by = (code: string) => body.current.rules.find((r: any) => r.ruleCode === code);
    expect(by('RULE-ECH-1')).toMatchObject({ lastVerifiedOn: '2025-06-01', stale: true });
    expect(by('RULE-NB-1')).toMatchObject({ lastVerifiedOn: null, stale: true });
    expect(by('RULE-RAB-3')).toMatchObject({ lastVerifiedOn: '2025-12-26' });
    expect(by('RULE-RAB-3').stale).toBeUndefined();
    expect(by('RULE-RAB-1').stale).toBeUndefined();
  });

  it('[CL-08] only future versions: the earliest is shown as current, no upcoming', async () => {
    addVersions(db, [
      makePublished('2027.1', '2027-06-01', verified),
      makePublished('2027.2', '2027-09-01', verified),
    ]);
    const body: any = bodyOf(await get(PATH));
    expect(body.current.version).toBe('2027.1');
    expect(body.upcoming.version).toBe('2027.2');
  });

  it('[CL-14] a stored content that fails its checksum is a 503 with Retry-After, nothing guessed', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified, { sha: 'f'.repeat(64) })]);
    const res = await get(PATH);
    expect(res.statusCode).toBe(503);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('[NFR-010] needs no session: no Cognito call, one catalogue read, no staff guard', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)]);
    const res = await get(PATH);
    expect(res.statusCode).toBe(200);
    expect(db.catalogReads).toBe(1);
    const reads = ddb.commandCalls(GetCommand).map((c) => (c.args[0].input as any).Key.SK);
    expect(reads.every((sk: string) => sk === 'CATALOG' || sk.startsWith('VER#'))).toBe(true);
  });
});
