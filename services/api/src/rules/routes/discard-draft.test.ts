// `DELETE /v1/admin/rules/drafts/{version}` (009 CL-17, CL-25, CL-26; data-model 009 section 3 "Draft discard") [US-068]
// [FR-200] [FR-202] [FR-194] [NFR-011] [NFR-013].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- untyped mock bodies */
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { RulesVersionViewSchema } from '@truffe-pet-health/shared/api/rules';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SUB } from '../../imports/routes/test-helpers.ts';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  cancelWith,
  installEditorProfile,
  installTransactions,
  makeBodyCall,
  type Tx,
} from './draft-test-helpers.ts';
import {
  SECRET_SUB,
  addVersions,
  contentVerified,
  installDb,
  makeDraft,
  makePublished,
  newDb,
  setupRulesTest,
  teardownRulesTest,
  type FakeDb,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeBodyCall(handler);
const at = (v: string): string => `/v1/admin/rules/drafts/${v}`;
const IF4 = { 'if-match': '"v4"' };
let db: FakeDb;
let tx: Tx;

beforeEach(() => {
  ddb.reset();
  setupRulesTest(['rules-editor']);
  process.env.AUDIT_TABLE_NAME = 'audit';
  db = newDb();
  installDb(ddb, db);
  installEditorProfile(ddb);
  tx = installTransactions(ddb, db);
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRulesTest();
});

const verified = contentVerified('2026-10-01');

function seedDraft(): ReturnType<typeof makeDraft> {
  const draft = makeDraft('2027.2', verified);
  addVersions(db, [makePublished('2026.1', '2026-04-22', verified)], {
    draft: draft.pointer,
    usedVersions: ['2026.1', '2027.2'],
  });
  db.versions.set(String(draft.item.SK), draft.item);
  return draft;
}

describe('DELETE /v1/admin/rules/drafts/{version}', () => {
  it('[FR-200] discards: 204, item deleted, pointer removed (not NULL), catalogVersion + 1, id kept as used', async () => {
    seedDraft();
    const res = await call('DELETE', at('2027.2'), { headers: IF4 });
    expect(res.statusCode).toBe(204);
    expect(res.body ?? '').toBe('');
    expect(db.versions.has('VER#2027.0002')).toBe(false);
    expect(db.versions.has('VER#2026.0001')).toBe(true);
    expect(db.catalog).toMatchObject({ catalogVersion: 4, usedVersions: ['2026.1', '2027.2'] });
    expect('draft' in (db.catalog as object)).toBe(false);
  });

  it('[FR-202] the three items carry the conditions of data-model section 3 with ALL_OLD, one token', async () => {
    seedDraft();
    await call('DELETE', at('2027.2'), { headers: IF4 });
    expect(tx.sent).toHaveLength(1);
    const input = tx.sent[0]!;
    expect(input.ClientRequestToken).toMatch(/^[0-9a-f]{36}$/);
    const [del, upd, audit] = input.TransactItems as any[];
    expect(del.Delete.ConditionExpression).toBe('#status = :draft AND #version = :v');
    expect(del.Delete.ExpressionAttributeValues).toEqual({ ':draft': 'draft', ':v': 4 });
    expect(del.Delete.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');
    expect(upd.Update.UpdateExpression).toBe('REMOVE #draft SET #cv = #cv + :one, #ua = :now');
    expect(upd.Update.ConditionExpression).toBe('#cv = :cv AND #draft.#vid = :id');
    expect(upd.Update.ExpressionAttributeValues).toMatchObject({ ':cv': 3, ':id': '2027.2' });
    expect(upd.Update.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');
    expect(audit.Put.TableName).toBe('audit');
  });

  it('[FR-194] the audit item rides in the same transaction (rules.draft_discarded)', async () => {
    seedDraft();
    await call('DELETE', at('2027.2'), { headers: IF4 });
    expect(tx.audits).toHaveLength(1);
    expect(tx.audits[0]).toMatchObject({
      action: 'rules.draft_discarded',
      actorId: SUB,
      actorRoles: ['rules-editor'],
      targetType: 'rules',
      targetId: 'eu-internal/2027.2',
      details: { version: '2027.2', fromVersion: '4' },
    });
  });

  it('[CL-17] the discarded id is never reused by the next draft', async () => {
    seedDraft();
    expect((await call('DELETE', at('2027.2'), { headers: IF4 })).statusCode).toBe(204);
    const created = await call('POST', '/v1/admin/rules/drafts');
    expect(created.statusCode).toBe(201);
    // the year of the clock is 2026: 2026.1 is published, 2027.2 is used; next of 2026 is 2026.2
    expect(RulesVersionViewSchema.parse(bodyOf(created)).version).toBe('2026.2');
    expect(db.catalog).toMatchObject({ usedVersions: ['2026.1', '2027.2', '2026.2'] });
  });

  it('[FR-202] a discarded draft cannot be discarded twice: 409 draft_not_found', async () => {
    seedDraft();
    await call('DELETE', at('2027.2'), { headers: IF4 });
    const res = await call('DELETE', at('2027.2'), { headers: IF4 });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'draft_not_found' },
    });
    expect(tx.sent).toHaveLength(1);
  });

  it('[FR-202] a published version is never deleted: 409 version_published', async () => {
    seedDraft();
    const res = await call('DELETE', at('2026.1'), { headers: { 'if-match': '"v5"' } });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'version_published' } });
    expect(tx.sent).toHaveLength(0);
    expect(db.versions.has('VER#2026.0001')).toBe(true);
  });

  it('[FR-202] an id never assigned or a non-canonical id is 404; a malformed id is 400', async () => {
    seedDraft();
    expect((await call('DELETE', at('2027.9'), { headers: IF4 })).statusCode).toBe(404);
    expect((await call('DELETE', at('2027.02'), { headers: IF4 })).statusCode).toBe(404);
    expect((await call('DELETE', at('latest'), { headers: IF4 })).statusCode).toBe(400);
    expect(tx.sent).toHaveLength(0);
  });

  it('[FR-200] a missing or malformed If-Match is 400 on the header', async () => {
    seedDraft();
    const missing = await call('DELETE', at('2027.2'));
    expect(missing.statusCode).toBe(400);
    expect(bodyOf(missing)).toMatchObject({
      details: { issues: [{ path: ['header', 'If-Match'], code: 'required' }] },
    });
    expect(
      (await call('DELETE', at('2027.2'), { headers: { 'if-match': 'abc' } })).statusCode,
    ).toBe(400);
    expect(tx.sent).toHaveLength(0);
  });

  it('[FR-202] a stale If-Match is 409 VERSION_CONFLICT with the current view, nothing deleted', async () => {
    seedDraft();
    const res = await call('DELETE', at('2027.2'), { headers: { 'if-match': '"v2"' } });
    expect(res.statusCode).toBe(409);
    const body = bodyOf(res) as Record<string, any>;
    expect(body.code).toBe('VERSION_CONFLICT');
    expect(RulesVersionViewSchema.parse(body.details.current).rowVersion).toBe(4);
    expect(JSON.stringify(body)).not.toContain(SECRET_SUB);
    expect(db.versions.has('VER#2027.0002')).toBe(true);
    expect(tx.sent).toHaveLength(0);
  });

  it('[FR-202] another editor saved between the read and the write: 409 with the current view', async () => {
    const draft = seedDraft();
    tx.failNext(
      cancelWith(
        { code: 'ConditionalCheckFailed', item: { ...draft.item, version: 5 } },
        { code: 'None' },
        { code: 'None' },
      ),
    );
    const res = await call('DELETE', at('2027.2'), { headers: IF4 });
    expect(res.statusCode).toBe(409);
    expect((bodyOf(res) as Record<string, any>).details.current.rowVersion).toBe(5);
    expect(db.versions.has('VER#2027.0002')).toBe(true);
    expect(tx.audits).toHaveLength(0);
  });

  it('[FR-202] published between the read and the write: 409 version_published', async () => {
    const draft = seedDraft();
    tx.failNext(
      cancelWith(
        { code: 'ConditionalCheckFailed', item: { ...draft.item, status: 'published' } },
        { code: 'None' },
        { code: 'None' },
      ),
    );
    const res = await call('DELETE', at('2027.2'), { headers: IF4 });
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'version_published' } });
  });

  it('[FR-200] a stale catalogue is re-read and the request rebuilt (new token), then 204', async () => {
    seedDraft();
    tx.failNext(
      cancelWith(
        { code: 'None' },
        { code: 'ConditionalCheckFailed', item: { ...db.catalog } },
        { code: 'None' },
      ),
      () => {
        db.catalog = { ...db.catalog, catalogVersion: 6 };
      },
    );
    const res = await call('DELETE', at('2027.2'), { headers: IF4 });
    expect(res.statusCode).toBe(204);
    expect(tx.sent).toHaveLength(2);
    expect(tx.sent[0]!.ClientRequestToken).not.toBe(tx.sent[1]!.ClientRequestToken);
    expect((tx.sent[1]!.TransactItems![1] as any).Update.ExpressionAttributeValues[':cv']).toBe(6);
    expect(tx.audits).toHaveLength(1);
  });

  it('[FR-200] the catalogue changing under every attempt: 503 with Retry-After after 3 retries', async () => {
    seedDraft();
    tx.failAlways(() =>
      cancelWith(
        { code: 'None' },
        { code: 'ConditionalCheckFailed', item: { ...db.catalog } },
        { code: 'None' },
      ),
    );
    const res = await call('DELETE', at('2027.2'), { headers: IF4 });
    expect(res.statusCode).toBe(503);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(tx.sent).toHaveLength(4);
    expect(db.versions.has('VER#2027.0002')).toBe(true);
  });

  it('[NFR-013] a transaction conflict is retried with the same token, never mapped to 404 or 409', async () => {
    seedDraft();
    tx.failNext(cancelWith({ code: 'TransactionConflict' }, { code: 'None' }, { code: 'None' }));
    const res = await call('DELETE', at('2027.2'), { headers: IF4 });
    expect(res.statusCode).toBe(204);
    expect(tx.sent).toHaveLength(2);
    expect(tx.sent[0]!.ClientRequestToken).toBe(tx.sent[1]!.ClientRequestToken);
  });

  it('[CL-25] support only, a non-staff caller and a stale token role get 404, nothing deleted', async () => {
    seedDraft();
    setupRulesTest(['support']);
    expect((await call('DELETE', at('2027.2'), { headers: IF4 })).statusCode).toBe(404);
    expect((await call('DELETE', at('2027.2'), { headers: IF4, claimGroups: [] })).statusCode).toBe(
      404,
    );
    expect(tx.sent).toHaveLength(0);
  });

  it('[NFR-011] over 60 writes per hour per account: 429, nothing deleted', async () => {
    seedDraft();
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => ({
      Attributes: { count: input.Key.PK.includes('rules-admin-write-sub') ? 61 : 1 },
    }));
    const res = await call('DELETE', at('2027.2'), { headers: IF4 });
    expect(res.statusCode).toBe(429);
    expect(tx.sent).toHaveLength(0);
  });
});
