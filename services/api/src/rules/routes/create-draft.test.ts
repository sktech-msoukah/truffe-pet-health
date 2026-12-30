// `POST /v1/admin/rules/drafts` (009 CL-17, CL-25, CL-26; data-model 009 section 3 "Draft create") [US-068] [FR-200] [FR-202]
// [FR-194] [NFR-011] [NFR-013].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument -- untyped mock bodies */
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { RulesVersionViewSchema } from '@truffe-pet-health/shared/api/rules';
import { mockClient } from 'aws-sdk-client-mock';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUB } from '../../imports/routes/test-helpers.ts';
import { logger } from '../../platform/logger.ts';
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
const PATH = '/v1/admin/rules/drafts';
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
  vi.restoreAllMocks();
  expectAllCommandsSafe(ddb);
  teardownRulesTest();
});

const verified = contentVerified('2026-10-01');
const published = (): ReturnType<typeof makePublished> =>
  makePublished('2026.1', '2026-04-22', verified);

describe('POST /v1/admin/rules/drafts', () => {
  it('[FR-200] the first draft from the seed is 2026.1 without lastVerified, ETag "v1", one 3-item transaction', async () => {
    const res = await call('POST', PATH);
    expect(res.statusCode).toBe(201);
    expect(res.headers.etag).toBe('"v1"');
    const body = RulesVersionViewSchema.parse(bodyOf(res));
    expect(body).toMatchObject({
      version: '2026.1',
      status: 'draft',
      state: 'draft',
      basedOn: 'seed',
      rowVersion: 1,
    });
    for (const rule of Object.values(body.content.rules)) {
      expect((rule as any).lastVerified).toBeUndefined();
    }
    expect(res.body).not.toContain('contentGz');
    expect(res.body).not.toContain(SUB);

    expect(tx.sent).toHaveLength(1);
    const input = tx.sent[0]!;
    expect(input.ClientRequestToken).toMatch(/^[0-9a-f]{36}$/);
    expect(input.TransactItems).toHaveLength(3);
    // catalogue written for the first time: `attribute_not_exists(PK)`, no NULL draft, catalogVersion 1
    expect(db.catalog).toMatchObject({
      packId: 'eu-internal',
      published: [],
      usedVersions: ['2026.1'],
      verification: {},
      catalogVersion: 1,
      draft: { versionId: '2026.1', sortKey: '2026.0001', basedOn: 'seed', createdBy: SUB },
    });
    const item = db.versions.get('VER#2026.0001') as any;
    expect(item).toMatchObject({
      versionId: '2026.1',
      status: 'draft',
      basedOn: 'seed',
      version: 1,
      createdBy: SUB,
      updatedByName: 'Thomas',
      engineMajor: 1,
    });
    const content = JSON.parse(gunzipSync(item.contentGz).toString('utf8'));
    expect(content.effectiveFrom).toBe(item.effectiveFrom);
    expect(item.contentBytes).toBe(Buffer.byteLength(JSON.stringify(content)));
  });

  it('[FR-194] the audit item rides in the same transaction (rules.draft_created, target rules)', async () => {
    await call('POST', PATH);
    expect(tx.audits).toHaveLength(1);
    expect(tx.audits[0]).toMatchObject({
      action: 'rules.draft_created',
      actorId: SUB,
      actorRoles: ['rules-editor'],
      targetType: 'rules',
      targetId: 'eu-internal/2026.1',
      details: { basedOn: 'seed', version: '2026.1' },
    });
    const kinds = tx.sent[0]!.TransactItems!.map((i) => Object.keys(i)[0]);
    expect(kinds).toEqual(['Put', 'Put', 'Put']);
    expect((tx.sent[0]!.TransactItems![2] as any).Put.TableName).toBe('audit');
  });

  it('[FR-200] the default base is the version in force, with its lastVerified values; the id is the next of the year', async () => {
    addVersions(db, [published()]);
    const res = await call('POST', PATH);
    expect(res.statusCode).toBe(201);
    const body = RulesVersionViewSchema.parse(bodyOf(res));
    expect(body).toMatchObject({ version: '2026.2', basedOn: '2026.1' });
    expect(body.content.rules['RULE-RAB-3'].lastVerified?.date).toBe('2026-10-01');
    const update = (tx.sent[0]!.TransactItems![1] as any).Update;
    expect(update.UpdateExpression).toBe(
      'SET #draft = :draft, #used = list_append(#used, :ids), #cv = #cv + :one, #ua = :now',
    );
    expect(update.ConditionExpression).toBe(
      '#cv = :cv AND (attribute_not_exists(#draft) OR attribute_type(#draft, :nullType))',
    );
    expect(update.ExpressionAttributeValues[':nullType']).toBe('NULL');
    expect(update.ExpressionAttributeValues[':cv']).toBe(3);
    expect(db.catalog).toMatchObject({
      catalogVersion: 4,
      usedVersions: ['2026.1', '2026.2'],
      draft: { versionId: '2026.2', sortKey: '2026.0002', basedOn: '2026.1' },
    });
  });

  it('[FR-200] a given published version is the base', async () => {
    const older = makePublished('2026.1', '2026-04-22', contentVerified('2026-01-01'));
    const newer = makePublished('2026.2', '2026-11-01', contentVerified('2026-10-01'));
    addVersions(db, [older, newer]);
    const res = await call('POST', PATH, { body: { basedOn: '2026.1' } });
    expect(res.statusCode).toBe(201);
    const body = RulesVersionViewSchema.parse(bodyOf(res));
    expect(body).toMatchObject({ version: '2026.3', basedOn: '2026.1' });
    expect(body.content.rules['RULE-RAB-3'].lastVerified?.date).toBe('2026-01-01');
  });

  it('[FR-200] an unknown or malformed basedOn: 404 and 400, nothing written', async () => {
    addVersions(db, [published()]);
    expect((await call('POST', PATH, { body: { basedOn: '2030.9' } })).statusCode).toBe(404);
    const bad = await call('POST', PATH, { body: { basedOn: 'latest' } });
    expect(bad.statusCode).toBe(400);
    expect((await call('POST', PATH, { body: { other: 1 } })).statusCode).toBe(400);
    expect(tx.sent).toHaveLength(0);
  });

  it('[FR-200] one open draft per pack: the second create is 409 draft_exists naming it, nothing written', async () => {
    const draft = makeDraft('2026.2', verified);
    addVersions(db, [published()], { draft: draft.pointer, usedVersions: ['2026.1', '2026.2'] });
    db.versions.set(String(draft.item.SK), draft.item);
    const res = await call('POST', PATH);
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'draft_exists', version: '2026.2' },
    });
    expect(tx.sent).toHaveLength(0);
  });

  it('[FR-200] a NULL draft pointer counts as no draft (readers and the condition accept both)', async () => {
    addVersions(db, [published()], { draft: null });
    expect((await call('POST', PATH)).statusCode).toBe(201);
  });

  it('[CL-17] the id of a discarded draft is never reused', async () => {
    addVersions(db, [published()], { usedVersions: ['2026.1', '2026.2', '2026.3'] });
    const body = RulesVersionViewSchema.parse(bodyOf(await call('POST', PATH)));
    expect(body.version).toBe('2026.4');
  });

  it('[CL-17] the seed id is taken when unused, else the creation rule applies', async () => {
    addVersions(db, [], { usedVersions: ['2026.1'], published: [] });
    db.catalog = { ...db.catalog, published: [] };
    const body = RulesVersionViewSchema.parse(bodyOf(await call('POST', PATH)));
    expect(body).toMatchObject({ version: '2026.2', basedOn: 'seed' });
  });

  it('[FR-200] a stale catalogue is re-read and the request rebuilt with a new id and a new token', async () => {
    addVersions(db, [published()]);
    tx.failNext(
      cancelWith(
        { code: 'None' },
        { code: 'ConditionalCheckFailed', item: { ...db.catalog } },
        { code: 'None' },
      ),
      () => {
        // another editor created and discarded a draft meanwhile: 2026.2 is used, catalogVersion moved
        db.catalog = { ...db.catalog, usedVersions: ['2026.1', '2026.2'], catalogVersion: 5 };
      },
    );
    const res = await call('POST', PATH);
    expect(res.statusCode).toBe(201);
    expect(RulesVersionViewSchema.parse(bodyOf(res)).version).toBe('2026.3');
    expect(tx.sent).toHaveLength(2);
    expect(tx.sent[0]!.ClientRequestToken).not.toBe(tx.sent[1]!.ClientRequestToken);
    expect(tx.audits).toHaveLength(1);
  });

  it('[FR-200] losing the race to another create is 409 draft_exists with the winner', async () => {
    addVersions(db, [published()]);
    const winner = { versionId: '2026.2', sortKey: '2026.0002' };
    tx.failNext(
      cancelWith(
        { code: 'None' },
        { code: 'ConditionalCheckFailed', item: { ...db.catalog, draft: winner } },
        { code: 'None' },
      ),
    );
    const res = await call('POST', PATH);
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'draft_exists', version: '2026.2' } });
    expect(tx.sent).toHaveLength(1);
  });

  it('[FR-200] the catalogue changing under every attempt: 503 with Retry-After after 3 retries', async () => {
    addVersions(db, [published()]);
    tx.failAlways(() =>
      cancelWith(
        { code: 'None' },
        { code: 'ConditionalCheckFailed', item: { ...db.catalog } },
        { code: 'None' },
      ),
    );
    const res = await call('POST', PATH);
    expect(res.statusCode).toBe(503);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(tx.sent).toHaveLength(4);
    expect(tx.audits).toHaveLength(0);
  });

  it('[FR-200] an item that already exists outside usedVersions is an invariant breach: 503 and RulesInvariantBroken', async () => {
    addVersions(db, [published()]);
    const error = vi.spyOn(logger, 'error');
    tx.failNext(
      cancelWith(
        { code: 'ConditionalCheckFailed', item: { versionId: '2026.2' } },
        { code: 'None' },
        { code: 'None' },
      ),
    );
    expect((await call('POST', PATH)).statusCode).toBe(503);
    expect(tx.sent).toHaveLength(1);
    const logged = error.mock.calls.find(([msg]) => msg === 'RulesInvariantBroken');
    expect(logged?.[1]).toMatchObject({
      event: 'RulesInvariantBroken',
      versionId: '2026.2',
      operation: 'draft_create',
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain(SUB);
  });

  it('[NFR-013] a transaction conflict is retried with the same token, never mapped to 404 or 409', async () => {
    tx.failNext(cancelWith({ code: 'TransactionConflict' }, { code: 'None' }, { code: 'None' }));
    const res = await call('POST', PATH);
    expect(res.statusCode).toBe(201);
    expect(tx.sent).toHaveLength(2);
    expect(tx.sent[0]!.ClientRequestToken).toBe(tx.sent[1]!.ClientRequestToken);
    expect(tx.audits).toHaveLength(1);
  });

  it('[NFR-013] a conflict that never clears is 503', async () => {
    tx.failAlways(() =>
      cancelWith({ code: 'TransactionConflict' }, { code: 'None' }, { code: 'None' }),
    );
    expect((await call('POST', PATH)).statusCode).toBe(503);
  });

  it('[FR-200] the editor name falls back to "Rules editor" without a display name', async () => {
    ddb.reset();
    installDb(ddb, db);
    installEditorProfile(ddb, null);
    tx = installTransactions(ddb, db);
    await call('POST', PATH);
    expect((db.versions.get('VER#2026.0001') as any).updatedByName).toBe('Rules editor');
  });

  it('[FR-200] an admin may create too', async () => {
    setupRulesTest(['admin']);
    process.env.AUDIT_TABLE_NAME = 'audit';
    expect((await call('POST', PATH)).statusCode).toBe(201);
    expect(tx.audits[0]).toMatchObject({ actorRoles: ['admin'] });
  });

  it('[CL-25] support only, a non-staff caller and a stale token role get 404, nothing written', async () => {
    setupRulesTest(['support']);
    expect((await call('POST', PATH)).statusCode).toBe(404);
    expect((await call('POST', PATH, { claimGroups: [] })).statusCode).toBe(404);
    setupRulesTest(['support']);
    expect((await call('POST', PATH, { claimGroups: ['rules-editor'] })).statusCode).toBe(404);
    expect(tx.sent).toHaveLength(0);
  });

  it('[NFR-011] over 60 writes per hour per account: 429, nothing written', async () => {
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => ({
      Attributes: { count: input.Key.PK.includes('rules-admin-write-sub') ? 61 : 1 },
    }));
    const res = await call('POST', PATH);
    expect(res.statusCode).toBe(429);
    expect(tx.sent).toHaveLength(0);
  });
});
