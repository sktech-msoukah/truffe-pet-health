// `GET /v1/admin/rules/versions/{version}` (009 CL-16, CL-25, F-20) [US-068] [FR-202] [FR-203] [NFR-011] [NFR-013].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- untyped mock bodies */
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { RulesVersionViewSchema } from '@truffe-pet-health/shared/api/rules';
import { mockClient } from 'aws-sdk-client-mock';
import { gzipSync } from 'node:zlib';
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
const at = (v: string): string => `/v1/admin/rules/versions/${v}`;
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

const verified = contentVerified('2026-10-01', { 'RULE-ECH-1': '2025-06-01', 'RULE-NB-1': null });

describe('GET /v1/admin/rules/versions/{version}', () => {
  it('[FR-202] a published version: content, metadata, derived state, no ETag', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)]);
    const res = await call('GET', at('2026.1'));
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBeUndefined();
    const body = RulesVersionViewSchema.parse(bodyOf(res));
    expect(body).toMatchObject({
      version: '2026.1',
      status: 'published',
      state: 'in_force',
      publishedAt: '2026-04-22T08:00:00.000Z',
      publishedByName: 'Staff Secret Name',
      withFailures: false,
      rowVersion: 5,
    });
    expect(body.content.rules['RULE-RAB-3'].params).toEqual({ waitingDays: 21 });
    expect(body.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(body.latestRun).toBeUndefined();
    expect(res.body).not.toContain('staff-sub-secret');
  });

  it('[FR-202] a draft: ETag "v<version>", state draft, basis and latest run', async () => {
    const draft = makeDraft('2027.2', verified, {
      latestRun: {
        runId: '01JH8Z3K6Q2W9V7R5T4N3M2P1R',
        runAt: '2026-12-23T08:00:00.000Z',
        contentSha256: 'a'.repeat(64),
        passed: 61,
        failed: 2,
        differs: 3,
      },
    });
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)], { draft: draft.pointer });
    db.versions.set(String(draft.item.SK), draft.item);
    const res = await call('GET', at('2027.2'));
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"v4"');
    const body = RulesVersionViewSchema.parse(bodyOf(res));
    expect(body).toMatchObject({
      version: '2027.2',
      status: 'draft',
      state: 'draft',
      basedOn: '2026.1',
      rowVersion: 4,
      latestRun: { passed: 61, failed: 2, differs: 3 },
    });
    expect(body.publishedAt).toBeUndefined();
    expect(res.body).not.toContain('contentGz');
  });

  it('[FR-203] effective verification per rule: content date, later re-verification, none', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)], {
      verification: {
        '2026.1': {
          'RULE-ECH-1': {
            date: '2026-12-01',
            source: 'EUR-Lex check',
            byName: 'Thomas',
            by: SECRET_SUB,
          },
          // older than the content date: the content wins
          'RULE-RAB-3': { date: '2026-01-01', source: 'old', byName: 'Anna' },
        },
      },
    });
    const body = RulesVersionViewSchema.parse(bodyOf(await call('GET', at('2026.1'))));
    expect(body.verification['RULE-ECH-1']).toEqual({
      date: '2026-12-01',
      byName: 'Thomas',
      source: 'EUR-Lex check',
      origin: 'reverification',
    });
    expect(body.verification['RULE-RAB-3']).toEqual({
      date: '2026-10-01',
      byName: 'Editor Secret Name',
      source: 'EUR-Lex 2026/133',
      origin: 'content',
    });
    expect(body.verification['RULE-NB-1']).toEqual({ date: null });
    expect(Object.keys(body.verification)).toHaveLength(12);
  });

  it('[FR-202] a version published with failures shows its justification to staff', async () => {
    const v = makePublished('2026.1', '2026-04-22', verified);
    v.entry.withFailures = true;
    v.item.justification = 'Malta removed from the list; cases expect the old list';
    addVersions(db, [v]);
    const body = RulesVersionViewSchema.parse(bodyOf(await call('GET', at('2026.1'))));
    expect(body.withFailures).toBe(true);
    expect(body.justification).toBe('Malta removed from the list; cases expect the old list');
  });

  it('[FR-202] a scheduled and a superseded version', async () => {
    addVersions(db, [
      makePublished('2026.1', '2026-04-22', verified),
      makePublished('2026.2', '2026-11-01', verified),
      makePublished('2027.1', '2027-06-01', verified),
    ]);
    const state = async (v: string) => (bodyOf(await call('GET', at(v))) as any).state;
    expect(await state('2026.1')).toBe('superseded');
    expect(await state('2026.2')).toBe('in_force');
    expect(await state('2027.1')).toBe('scheduled');
  });

  it('[F-20] unknown version: 404; a non-canonical id sharing the sort key never resolves', async () => {
    const draft = makeDraft('2027.2', verified);
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)], { draft: draft.pointer });
    db.versions.set(String(draft.item.SK), draft.item);
    expect((await call('GET', at('2030.9'))).statusCode).toBe(404);
    expect((await call('GET', at('2027.02'))).statusCode).toBe(404);
    expect((await call('GET', at('2027.0002'))).statusCode).toBe(404);
    expect((await call('GET', at('2027.2'))).statusCode).toBe(200);
  });

  it('[NFR-013] a malformed id is a 400 with the path issue', async () => {
    const res = await call('GET', at('2027-2'));
    expect(res.statusCode).toBe(400);
    expect((bodyOf(res) as any).details.issues[0].path[0]).toBe('path');
  });

  it('[CL-25] support only and non-staff callers get 404, nothing read', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)]);
    setupRulesTest(['support']);
    expect((await call('GET', at('2026.1'))).statusCode).toBe(404);
    setupRulesTest(['admin']);
    expect((await call('GET', at('2026.1'))).statusCode).toBe(200);
    setupRulesTest(['support']);
    ddb.resetHistory();
    expect((await call('GET', at('2026.1'), { claimGroups: ['rules-editor'] })).statusCode).toBe(
      404,
    );
    expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
  });

  it('[FR-202] the version item is read strongly consistent', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)]);
    await call('GET', at('2026.1'));
    expect(db.versionReads).toEqual([{ sk: 'VER#2026.0001', consistent: true }]);
  });

  it('[CL-14] a stored content that fails its checksum, or is not gzip, is a 503', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified, { sha: 'f'.repeat(64) })]);
    expect((await call('GET', at('2026.1'))).statusCode).toBe(503);
    const bad = makePublished('2026.2', '2026-11-01', verified, {
      gz: gzipSync(Buffer.from('{"not":"a version"}')),
    });
    addVersions(db, [bad]);
    expect((await call('GET', at('2026.2'))).statusCode).toBe(503);
    bad.item.contentGz = new Uint8Array([1, 2, 3]);
    expect((await call('GET', at('2026.2'))).statusCode).toBe(503);
  });

  it('[NFR-011] over 600 reads per hour per account: 429', async () => {
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => ({
      Attributes: { count: input.Key.PK.includes('admin-read-sub') ? 601 : 1 },
    }));
    expect((await call('GET', at('2026.1'))).statusCode).toBe(429);
  });
});
