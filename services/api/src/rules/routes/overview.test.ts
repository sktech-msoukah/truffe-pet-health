// `GET /v1/admin/rules` (009 CL-16, CL-25) [US-068] [FR-202] [FR-205] [NFR-010] [NFR-011] [NFR-013].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return -- untyped mock bodies */
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { RulesOverviewSchema } from '@truffe-pet-health/shared/api/rules';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  SECRET_SUB,
  addVersions,
  contentVerified,
  installDb,
  makeDraft,
  makePublished,
  makeRulesCall,
  newDb,
  setupRulesTest,
  teardownRulesTest,
  type FakeDb,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeRulesCall(handler);
const PATH = '/v1/admin/rules';
let db: FakeDb;

beforeEach(() => {
  ddb.reset();
  setupRulesTest(['rules-editor']);
  db = newDb();
  installDb(ddb, db);
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRulesTest();
});

const fresh = contentVerified('2026-10-01');

describe('GET /v1/admin/rules', () => {
  it('[US-068] a rules editor and an admin read the overview of an empty environment', async () => {
    for (const groups of [['rules-editor'], ['admin']]) {
      setupRulesTest(groups);
      const res = await call('GET', PATH);
      expect(res.statusCode).toBe(200);
      expect(RulesOverviewSchema.parse(bodyOf(res))).toEqual({
        packId: 'eu-internal',
        engine: { version: '1.0.0', major: 1 },
        current: null,
        versions: [],
        draft: null,
        staleness: { sixMonths: [], twelveMonths: [] },
      });
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('[CL-25] support only, a non-staff caller and a stale token role get 404, nothing is read', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', fresh)]);
    setupRulesTest(['support']);
    expect((await call('GET', PATH)).statusCode).toBe(404);
    setupRulesTest([]);
    expect((await call('GET', PATH, { claimGroups: [] })).statusCode).toBe(404);
    // token says rules-editor, Cognito no longer does (role removed)
    setupRulesTest(['support']);
    expect((await call('GET', PATH, { claimGroups: ['rules-editor'] })).statusCode).toBe(404);
    expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
  });

  it('[FR-202] [FR-168] lists the published versions newest first with a derived state, and the current one', async () => {
    addVersions(db, [
      makePublished('2026.1', '2026-04-22', fresh),
      makePublished('2026.2', '2026-11-01', fresh),
      makePublished('2027.1', '2027-06-01', fresh),
    ]);
    const res = await call('GET', PATH);
    const body = RulesOverviewSchema.parse(bodyOf(res));
    expect(body.current).toBe('2026.2');
    expect(body.versions.map((v) => [v.version, v.state])).toEqual([
      ['2027.1', 'scheduled'],
      ['2026.2', 'in_force'],
      ['2026.1', 'superseded'],
    ]);
    expect(body.versions[0]).toMatchObject({
      publishedByName: 'Staff Secret Name',
      withFailures: false,
    });
    expect(res.body).not.toContain('staff-sub-secret');
    expect(res.body).not.toContain('contentGz');
  });

  it('[US-068] [FR-202] the open draft: id, basis, last editor and the latest run summary, without its content', async () => {
    const draft = makeDraft('2027.2', fresh, {
      latestRun: {
        runId: '01JH8Z3K6Q2W9V7R5T4N3M2P1R',
        runAt: '2026-12-23T08:00:00.000Z',
        contentSha256: 'a'.repeat(64),
        engineVersion: '1.0.0',
        total: 64,
        passed: 61,
        failed: 2,
        differs: 3,
      },
    });
    addVersions(db, [makePublished('2026.1', '2026-04-22', fresh)], {
      draft: draft.pointer,
      usedVersions: ['2026.1', '2027.2'],
    });
    db.versions.set(String(draft.item.SK), draft.item);
    const res = await call('GET', PATH);
    const body = RulesOverviewSchema.parse(bodyOf(res));
    expect(body.draft).toEqual({
      version: '2027.2',
      basedOn: '2026.1',
      updatedAt: '2026-12-22T15:00:00.000Z',
      updatedByName: 'Thomas',
      latestRun: {
        runId: '01JH8Z3K6Q2W9V7R5T4N3M2P1R',
        runAt: '2026-12-23T08:00:00.000Z',
        contentSha256: 'a'.repeat(64),
        passed: 61,
        failed: 2,
        differs: 3,
      },
    });
    expect(res.body).not.toContain(SECRET_SUB);
    // the draft read is strongly consistent and projects no content
    const draftRead = ddb
      .commandCalls(GetCommand)
      .map((c) => c.args[0].input as any)
      .find((i) => i.Key.SK === draft.item.SK);
    expect(draftRead.ConsistentRead).toBe(true);
    expect(JSON.stringify(draftRead.ExpressionAttributeNames)).not.toContain('contentGz');
  });

  it('[FR-202] a draft pointer without its item still shows the catalogue data', async () => {
    const draft = makeDraft('2027.2');
    addVersions(db, [makePublished('2026.1', '2026-04-22', fresh)], { draft: draft.pointer });
    const body = RulesOverviewSchema.parse(bodyOf(await call('GET', PATH)));
    expect(body.draft).toMatchObject({
      version: '2027.2',
      basedOn: '2026.1',
      updatedAt: '2026-12-20T10:00:00.000Z',
      updatedByName: 'Rules editor',
    });
  });

  it('[FR-205] [FR-170] 6- and 12-month staleness lists of the version in force (missing date counts)', async () => {
    addVersions(db, [
      makePublished(
        '2026.1',
        '2026-04-22',
        contentVerified('2026-10-01', {
          'RULE-ECH-1': '2025-06-01', // stale and due
          'RULE-NB-1': '2026-05-01', // due, not stale
          'RULE-RAB-3': '2025-12-26', // exactly 12 months: due, not stale
          'RULE-YNG-1': null, // no date: both
        }),
      ),
    ]);
    const body = RulesOverviewSchema.parse(bodyOf(await call('GET', PATH)));
    expect(body.staleness.sixMonths).toEqual([
      { ruleCode: 'RULE-ECH-1', lastVerifiedOn: '2025-06-01' },
      { ruleCode: 'RULE-NB-1', lastVerifiedOn: '2026-05-01' },
      { ruleCode: 'RULE-RAB-3', lastVerifiedOn: '2025-12-26' },
      { ruleCode: 'RULE-YNG-1', lastVerifiedOn: null },
    ]);
    expect(body.staleness.twelveMonths).toEqual([
      { ruleCode: 'RULE-ECH-1', lastVerifiedOn: '2025-06-01' },
      { ruleCode: 'RULE-YNG-1', lastVerifiedOn: null },
    ]);
  });

  it('[FR-203] a re-verification overlay removes a rule from the lists', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', contentVerified('2025-01-01'))], {
      verification: {
        '2026.1': Object.fromEntries(
          [
            'RULE-ID-1',
            'RULE-RAB-1',
            'RULE-RAB-2',
            'RULE-RAB-3',
            'RULE-RAB-4',
            'RULE-RAB-5',
            'RULE-TRV-1',
            'RULE-TRV-2',
            'RULE-PSP-1',
            'RULE-NB-1',
            'RULE-YNG-1',
          ].map((code) => [code, { date: '2026-12-01' }]),
        ),
      },
    });
    const body = RulesOverviewSchema.parse(bodyOf(await call('GET', PATH)));
    expect(body.staleness.sixMonths.map((r) => r.ruleCode)).toEqual(['RULE-ECH-1']);
    expect(body.staleness.twelveMonths.map((r) => r.ruleCode)).toEqual(['RULE-ECH-1']);
  });

  it('[NFR-010] the catalogue read is strongly consistent', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', fresh)]);
    await call('GET', PATH);
    const catalogRead = ddb
      .commandCalls(GetCommand)
      .map((c) => c.args[0].input as any)
      .find((i) => i.Key.SK === 'CATALOG');
    expect(catalogRead.ConsistentRead).toBe(true);
  });

  it('[NFR-011] over 600 reads per hour per account: 429 with Retry-After, nothing read', async () => {
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => ({
      Attributes: { count: input.Key.PK.includes('admin-read-sub') ? 601 : 1 },
    }));
    const res = await call('GET', PATH);
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(
      ddb.commandCalls(GetCommand).filter((c) => (c.args[0].input as any).Key.SK === 'CATALOG'),
    ).toHaveLength(0);
  });

  it('[CL-14] a corrupt content of the version in force is a 503, not an empty list', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', fresh, { sha: 'f'.repeat(64) })]);
    const res = await call('GET', PATH);
    expect(res.statusCode).toBe(503);
  });
});
