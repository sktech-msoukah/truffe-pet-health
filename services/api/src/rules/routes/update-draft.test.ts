// `PUT /v1/admin/rules/drafts/{version}` (009 CL-18, CL-25, CL-26; data-model 009 section 3 "Draft update") [US-068] [FR-200]
// [FR-202] [FR-194] [NFR-011] [NFR-013].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- untyped mock bodies */
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { RulesVersionViewSchema } from '@truffe-pet-health/shared/api/rules';
import { RulesVersionContentSchema } from '@truffe-pet-health/shared/rules/version';
import { mockClient } from 'aws-sdk-client-mock';
import { randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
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
  SECRET_NAME,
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

type Json = Record<string, any>;
const verified = contentVerified('2026-10-01', { 'RULE-NB-1': null });
/** The stored form of a draft: the content as the routes store it (parsed, canonical). */
const stored = (): Json =>
  RulesVersionContentSchema.parse({ ...structuredClone(verified), effectiveFrom: '2027-01-01' });

/** What the editor sends back: the view content (no staff `sub`, `by` is never exposed). */
const clientContent = (): Json => {
  const content = structuredClone(stored());
  for (const rule of Object.values<Json>(content.rules)) delete rule.lastVerified?.by;
  return content;
};

function seedDraft(over: Record<string, unknown> = {}): ReturnType<typeof makeDraft> {
  const draft = makeDraft('2027.2', stored(), over);
  addVersions(db, [makePublished('2026.1', '2026-04-22', verified)], {
    draft: draft.pointer,
    usedVersions: ['2026.1', '2027.2'],
  });
  db.versions.set(String(draft.item.SK), draft.item);
  return draft;
}

const put = (content: Json, headers: Record<string, string> = IF4, extra: Json = {}) =>
  call('PUT', at('2027.2'), { body: { content, ...extra }, headers });

describe('PUT /v1/admin/rules/drafts/{version}', () => {
  it('[FR-200] saves: 200, ETag "v5", content replaced, latest run cleared, version + 1', async () => {
    seedDraft({
      latestRun: {
        runId: '01JH8Z3K6Q2W9V7R5T4N3M2P1R',
        runAt: '2026-12-23T08:00:00.000Z',
        contentSha256: 'a'.repeat(64),
        passed: 61,
        failed: 2,
        differs: 3,
      },
    });
    const content = clientContent();
    content.rules['RULE-RAB-3'].params.waitingDays = 22;
    const res = await put(content);
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"v5"');
    const body = RulesVersionViewSchema.parse(bodyOf(res));
    expect(body).toMatchObject({ version: '2027.2', status: 'draft', rowVersion: 5 });
    expect(body.latestRun).toBeUndefined();
    expect(body.content.rules['RULE-RAB-3'].params).toEqual({ waitingDays: 22 });
    expect(res.body).not.toContain(SECRET_SUB);
    expect(res.body).not.toContain('contentGz');

    const item = db.versions.get('VER#2027.0002') as Json;
    expect(item).toMatchObject({
      version: 5,
      updatedBy: SUB,
      updatedByName: 'Thomas',
      updatedAt: '2026-12-26T09:00:00.000Z',
    });
    expect(item.latestRun).toBeUndefined();
    expect(
      JSON.parse(gunzipSync(item.contentGz).toString('utf8')).rules['RULE-RAB-3'].params,
    ).toEqual({
      waitingDays: 22,
    });
    expect(item.contentSha256).toBe(body.contentSha256);
  });

  it('[FR-202] the write is conditioned on status draft and the version, with ALL_OLD', async () => {
    seedDraft();
    const content = clientContent();
    content.rules['RULE-RAB-3'].params.waitingDays = 22;
    await put(content);
    const input = tx.sent[0]!;
    expect(input.ClientRequestToken).toMatch(/^[0-9a-f]{36}$/);
    const update = (input.TransactItems![0] as any).Update;
    expect(update.ConditionExpression).toBe('#status = :draft AND #version = :v');
    expect(update.ExpressionAttributeValues).toMatchObject({ ':draft': 'draft', ':v': 4 });
    expect(update.UpdateExpression).toContain('REMOVE #latestRun ADD #version :one');
    expect(update.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');
    expect(input.TransactItems).toHaveLength(2);
  });

  it('[FR-194] the audit item rides in the transaction: sections and rule codes, never texts, the reason', async () => {
    seedDraft();
    const content = clientContent();
    content.rules['RULE-RAB-3'].params.waitingDays = 22;
    content.effectiveFrom = '2027-02-01';
    await put(content, IF4, { reason: 'Impl. Reg. amended' });
    expect(tx.audits).toHaveLength(1);
    expect(tx.audits[0]).toMatchObject({
      action: 'rules.draft_updated',
      actorId: SUB,
      targetType: 'rules',
      targetId: 'eu-internal/2027.2',
      reason: 'Impl. Reg. amended',
      details: {
        sections: 'effectiveFrom,rules',
        rules: 'RULE-RAB-3',
        fromVersion: '4',
        toVersion: '5',
      },
    });
    const text = JSON.stringify(tx.audits[0]);
    expect(text).not.toContain('waitingDays');
    expect(text).not.toContain(SECRET_NAME);
  });

  it('[FR-200] waitingDays 400 is 400 out_of_bounds and nothing is written', async () => {
    seedDraft();
    const content = clientContent();
    content.rules['RULE-RAB-3'].params.waitingDays = 400;
    const res = await put(content);
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: {
        issues: [
          {
            path: ['body', 'content', 'rules', 'RULE-RAB-3', 'params', 'waitingDays'],
            code: 'out_of_bounds',
            params: { min: 0, max: 90 },
          },
        ],
      },
    });
    expect(tx.sent).toHaveLength(0);
  });

  it('[FR-200] an unknown rule code and a missing translation are 400', async () => {
    seedDraft();
    const content = clientContent();
    content.rules['RULE-XXX-9'] = content.rules['RULE-RAB-3'];
    delete content.rules['RULE-NB-1'];
    delete content.rules['RULE-ECH-1'].text.en;
    const res = await put(content);
    expect(res.statusCode).toBe(400);
    const codes = (bodyOf(res) as Json).details.issues.map((i: Json) => i.code);
    expect(codes).toEqual(
      expect.arrayContaining(['unknown_rule', 'missing_rule', 'missing_translation']),
    );
    expect(tx.sent).toHaveLength(0);
  });

  it('[FR-200] a missing or malformed If-Match is 400 on the header', async () => {
    seedDraft();
    const content = clientContent();
    content.rules['RULE-RAB-3'].params.waitingDays = 22;
    const missing = await put(content, {});
    expect(missing.statusCode).toBe(400);
    expect(bodyOf(missing)).toMatchObject({
      details: { issues: [{ path: ['header', 'If-Match'], code: 'required' }] },
    });
    const bad = await put(content, { 'if-match': 'abc' });
    expect(bad.statusCode).toBe(400);
    expect(bodyOf(bad)).toMatchObject({ details: { issues: [{ code: 'invalid_format' }] } });
    expect(tx.sent).toHaveLength(0);
  });

  it('[FR-202] a stale If-Match is 409 VERSION_CONFLICT with the current view, nothing written', async () => {
    seedDraft();
    const content = clientContent();
    content.rules['RULE-RAB-3'].params.waitingDays = 22;
    const res = await put(content, { 'if-match': '"v3"' });
    expect(res.statusCode).toBe(409);
    const body = bodyOf(res) as Json;
    expect(body.code).toBe('VERSION_CONFLICT');
    expect(RulesVersionViewSchema.parse(body.details.current)).toMatchObject({
      version: '2027.2',
      rowVersion: 4,
    });
    expect(JSON.stringify(body)).not.toContain(SECRET_SUB);
    expect(tx.sent).toHaveLength(0);
  });

  it('[FR-202] a PUT on a published version is 409 version_published, nothing written', async () => {
    seedDraft();
    const content = clientContent();
    const res = await call('PUT', at('2026.1'), {
      body: { content },
      headers: { 'if-match': '"v5"' },
    });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'version_published' },
    });
    expect(tx.sent).toHaveLength(0);
  });

  it('[FR-202] a discarded id is 409 draft_not_found, an id never assigned is 404', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)], {
      usedVersions: ['2026.1', '2027.2'],
    });
    const content = clientContent();
    const gone = await put(content);
    expect(gone.statusCode).toBe(409);
    expect(bodyOf(gone)).toMatchObject({ details: { reason: 'draft_not_found' } });
    const never = await call('PUT', at('2027.9'), { body: { content }, headers: IF4 });
    expect(never.statusCode).toBe(404);
    const malformed = await call('PUT', at('2027.02'), { body: { content }, headers: IF4 });
    expect(malformed.statusCode).toBe(404);
    expect(tx.sent).toHaveLength(0);
  });

  it('[CL-18] lastVerified.by and byName are set by the server; a client-supplied value is ignored', async () => {
    seedDraft();
    const content = clientContent();
    // changed date: stamped with the editor, whatever the client sent
    content.rules['RULE-ECH-1'].lastVerified = {
      date: '2026-12-01',
      source: 'EUR-Lex 2026/133',
      by: 'attacker',
      byName: 'Mallory',
    };
    // unchanged date and source: the stored stamp stays
    content.rules['RULE-RAB-3'].lastVerified.by = 'attacker';
    content.rules['RULE-RAB-3'].lastVerified.byName = 'Mallory';
    // a rule that had no date gets one: stamped
    content.rules['RULE-NB-1'].lastVerified = { date: '2026-12-02', source: 'Journal officiel' };
    const res = await put(content);
    expect(res.statusCode).toBe(200);
    const saved = JSON.parse(
      gunzipSync((db.versions.get('VER#2027.0002') as Json).contentGz).toString('utf8'),
    );
    expect(saved.rules['RULE-ECH-1'].lastVerified).toEqual({
      date: '2026-12-01',
      source: 'EUR-Lex 2026/133',
      by: SUB,
      byName: 'Thomas',
    });
    expect(saved.rules['RULE-RAB-3'].lastVerified).toMatchObject({
      by: SECRET_SUB,
      byName: SECRET_NAME,
    });
    expect(saved.rules['RULE-NB-1'].lastVerified).toMatchObject({ by: SUB, byName: 'Thomas' });
    expect(JSON.stringify(saved)).not.toContain('attacker');
    expect(JSON.stringify(saved)).not.toContain('Mallory');
    expect(res.body).not.toContain(SUB);
    expect(res.body).toContain('Thomas');
  });

  it('[CL-18] a lastVerified date after today is 400 out_of_range', async () => {
    seedDraft();
    const content = clientContent();
    content.rules['RULE-ECH-1'].lastVerified = { date: '2026-12-27', source: 'EUR-Lex 2026/133' };
    const res = await put(content);
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: {
        issues: [
          {
            path: ['body', 'content', 'rules', 'RULE-ECH-1', 'lastVerified', 'date'],
            code: 'out_of_range',
            params: { max: '2026-12-26' },
          },
        ],
      },
    });
    expect(tx.sent).toHaveLength(0);
  });

  it('[NFR-023] French typography is normalised before storage', async () => {
    seedDraft();
    const content = clientContent();
    content.rules['RULE-RAB-3'].text.fr = 'Délai : 21 jours « minimum » !';
    const res = await put(content);
    expect(res.statusCode).toBe(200);
    const saved = JSON.parse(
      gunzipSync((db.versions.get('VER#2027.0002') as Json).contentGz).toString('utf8'),
    );
    expect(saved.rules['RULE-RAB-3'].text.fr).toBe(
      'Délai\u00A0: 21 jours «\u00A0minimum\u00A0»\u00A0!',
    );
  });

  it('[CL-18] an identical body is 400 no_changes, nothing written', async () => {
    seedDraft();
    const res = await put(clientContent());
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: { issues: [{ path: ['body'], code: 'no_changes' }] },
    });
    expect(tx.sent).toHaveLength(0);
  });

  it('[CL-18] over 300 KB compressed is 413, nothing written', async () => {
    seedDraft();
    const content = clientContent();
    content.nationalNotes = Array.from({ length: 100 }, (_, i) => ({
      noteId: `note-${i}`,
      destination: 'FR',
      text: { fr: randomBytes(1500).toString('base64'), en: randomBytes(1500).toString('base64') },
      legalBasis: {
        fr: randomBytes(1500).toString('base64'),
        en: randomBytes(1500).toString('base64'),
      },
    }));
    const res = await put(content);
    expect(res.statusCode).toBe(413);
    expect(bodyOf(res)).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect(tx.sent).toHaveLength(0);
  });

  it('[FR-202] another editor saved first (condition fails, ALL_OLD at another version): 409 with the current view', async () => {
    const draft = seedDraft();
    const content = clientContent();
    content.rules['RULE-RAB-3'].params.waitingDays = 22;
    tx.failNext(
      cancelWith(
        { code: 'ConditionalCheckFailed', item: { ...draft.item, version: 5 } },
        { code: 'None' },
      ),
    );
    const res = await put(content);
    expect(res.statusCode).toBe(409);
    expect((bodyOf(res) as Json).details.current.rowVersion).toBe(5);
    expect(tx.audits).toHaveLength(0);
  });

  it('[FR-202] published or discarded between the read and the write: 409 version_published and draft_not_found', async () => {
    const draft = seedDraft();
    const content = clientContent();
    content.rules['RULE-RAB-3'].params.waitingDays = 22;
    tx.failNext(
      cancelWith(
        { code: 'ConditionalCheckFailed', item: { ...draft.item, status: 'published' } },
        { code: 'None' },
      ),
    );
    const published = await put(content);
    expect(bodyOf(published)).toMatchObject({ details: { reason: 'version_published' } });
    tx.failNext(cancelWith({ code: 'ConditionalCheckFailed' }, { code: 'None' }));
    const gone = await put(content);
    expect(gone.statusCode).toBe(409);
    expect(bodyOf(gone)).toMatchObject({ details: { reason: 'draft_not_found' } });
  });

  it('[NFR-013] a transaction conflict is retried with the same token; one that never clears is 503', async () => {
    seedDraft();
    const content = clientContent();
    content.rules['RULE-RAB-3'].params.waitingDays = 22;
    tx.failNext(cancelWith({ code: 'TransactionConflict' }, { code: 'None' }));
    expect((await put(content)).statusCode).toBe(200);
    expect(tx.sent).toHaveLength(2);
    expect(tx.sent[0]!.ClientRequestToken).toBe(tx.sent[1]!.ClientRequestToken);
    expect(tx.audits).toHaveLength(1);

    ddb.reset();
    installDb(ddb, db);
    installEditorProfile(ddb);
    tx = installTransactions(ddb, db);
    tx.failAlways(() => cancelWith({ code: 'ThrottlingError' }, { code: 'None' }));
    content.rules['RULE-RAB-3'].params.waitingDays = 23;
    const res = await call('PUT', at('2027.2'), {
      body: { content },
      headers: { 'if-match': '"v5"' },
    });
    expect(res.statusCode).toBe(503);
  });

  it('[CL-25] support only, a non-staff caller and a stale token role get 404, nothing written', async () => {
    seedDraft();
    const content = clientContent();
    setupRulesTest(['support']);
    expect((await put(content)).statusCode).toBe(404);
    expect(
      (await call('PUT', at('2027.2'), { body: { content }, headers: IF4, claimGroups: [] }))
        .statusCode,
    ).toBe(404);
    expect(tx.sent).toHaveLength(0);
  });

  it('[NFR-011] over 60 writes per hour per account: 429, nothing written', async () => {
    seedDraft();
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => ({
      Attributes: { count: input.Key.PK.includes('rules-admin-write-sub') ? 61 : 1 },
    }));
    const res = await put(clientContent());
    expect(res.statusCode).toBe(429);
    expect(tx.sent).toHaveLength(0);
  });
});
