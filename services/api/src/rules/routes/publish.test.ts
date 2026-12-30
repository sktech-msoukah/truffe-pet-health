// `POST /v1/admin/rules/drafts/{version}/publish` (009 CL-21, CL-24, CL-26; D9, D11) [US-068] [FR-201] [FR-202] [FR-204]
// [FR-194] [NFR-011] [NFR-013]. A run through the route and a publication through the route share the fake table.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument -- untyped mock bodies */
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ENGINE_VERSION } from '@truffe-pet-health/rules-engine';
import { RulesVersionViewSchema } from '@truffe-pet-health/shared/api/rules';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canceled } from '../../imports/routes/test-helpers.ts';
import { logger } from '../../platform/logger.ts';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import { overlayIdsToPrune } from '../publish.ts';
import { parseCatalogItem } from '../catalog.ts';
import {
  callWithBody,
  installTransactions,
  newTxWorld,
  type TxWorld,
} from './run-publish.test-helpers.ts';
import {
  NOW,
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
const call = callWithBody(handler);
const RUN_ID = '01JH8Z3K6Q2W9V7R5T4N3M2P1R';
const JUSTIFICATION = 'The waiting period of 30 days is intentional for the 2027 reform';
const runsPath = (v: string) => `/v1/admin/rules/drafts/${v}/runs`;
const publishPath = (v: string) => `/v1/admin/rules/drafts/${v}/publish`;
const IF_MATCH = { 'if-match': '"v4"' };
let db: FakeDb;
let tx: TxWorld;

beforeEach(() => {
  ddb.reset();
  setupRulesTest(['rules-editor']);
  process.env.AUDIT_TABLE_NAME = 'audit';
  db = newDb();
  tx = newTxWorld();
  installDb(ddb, db);
  installTransactions(ddb, db, tx);
});
afterEach(() => {
  vi.restoreAllMocks();
  expectAllCommandsSafe(ddb);
  teardownRulesTest();
});

const verified = contentVerified('2026-10-01');
const slow = (): Record<string, unknown> => {
  const c = structuredClone(verified) as any;
  c.rules['RULE-RAB-3'].params.waitingDays = 30;
  return c as Record<string, unknown>;
};

const goodRun = {
  runId: RUN_ID,
  runAt: '2026-12-26T08:00:00.000Z',
  engineVersion: ENGINE_VERSION,
  total: 68,
  passed: 68,
  failed: 0,
  differs: 2,
};

/** A draft 2027.2 (version 4) on top of the published 2026.1; `run` is stored as its latest run (its checksum is the draft's). */
function seed(
  content: Record<string, unknown> = verified,
  run: Record<string, unknown> | null = goodRun,
  over: Record<string, unknown> = {},
): void {
  const draft = makeDraft('2027.2', content, over);
  if (run !== null) {
    draft.item.latestRun = { contentSha256: draft.item.contentSha256, ...run };
  }
  addVersions(db, [makePublished('2026.1', '2026-04-22', verified)], { draft: draft.pointer });
  db.versions.set(String(draft.item.SK), draft.item);
}

const publish = (
  body: unknown = { runId: RUN_ID },
  headers: Record<string, string> = IF_MATCH,
  path = publishPath('2027.2'),
) => call('POST', path, { body, headers });

const reason = (res: { body?: string | undefined }): unknown =>
  (JSON.parse(res.body ?? '{}') as { details?: { reason?: unknown } }).details?.reason;

describe('POST /v1/admin/rules/drafts/{version}/publish', () => {
  it('[NFR-011] [SC-m6] over 60 writes per hour per account: 429 RATE_LIMITED with Retry-After, nothing published', async () => {
    seed();
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => ({
      Attributes: { count: input.Key.PK.includes('rules-admin-write-sub') ? 61 : 1 },
    }));
    const res = await publish();
    expect(res.statusCode).toBe(429);
    expect(bodyOf(res)).toMatchObject({ code: 'RATE_LIMITED' });
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(tx.commands).toHaveLength(0);
  });

  it('[FR-202] [CR-03] a non-canonical id (2027.02) is 404, never 409 draft_not_found; nothing read or written', async () => {
    seed();
    const res = await publish({ runId: RUN_ID }, IF_MATCH, publishPath('2027.02'));
    expect(res.statusCode).toBe(404);
    expect(tx.commands).toHaveLength(0);
    expect((await publish({ runId: RUN_ID }, IF_MATCH, publishPath('2027.9'))).statusCode).toBe(
      409,
    );
  });

  it('[FR-201] RulesInvariantBroken: a draft item that the catalogue does not name is 503 with the log, nothing written', async () => {
    seed();
    delete db.catalog!.draft;
    const error = vi.spyOn(logger, 'error');
    const res = await publish();
    expect(res.statusCode).toBe(503);
    expect(tx.commands).toHaveLength(0);
    const logged = error.mock.calls.find(([msg]) => msg === 'RulesInvariantBroken');
    expect(logged?.[1]).toMatchObject({
      event: 'RulesInvariantBroken',
      packId: 'eu-internal',
      versionId: '2027.2',
    });
  });

  it('[FR-201] RulesCatalogTooLarge: a catalogue over 200 KB after pruning is 503 with the log, nothing written', async () => {
    seed();
    const filler: Record<string, unknown> = {};
    for (let i = 0; i < 1500; i += 1) {
      filler[`RULE-X-${String(i)}`] = { date: '2026-10-01', source: 'x'.repeat(200) };
    }
    // the version in force is never pruned: its overlay alone exceeds the hard limit
    db.catalog = { ...db.catalog!, verification: { '2026.1': filler } };
    const error = vi.spyOn(logger, 'error');
    const res = await publish();
    expect(res.statusCode).toBe(503);
    expect(tx.commands).toHaveLength(0);
    const logged = error.mock.calls.find(([msg]) => msg === 'RulesCatalogTooLarge');
    expect(logged?.[1]).toMatchObject({ event: 'RulesCatalogTooLarge', packId: 'eu-internal' });
  });

  it('[FR-201] [FR-204] publishes: ONE transaction, the version immutable, the catalogue appended, the draft removed', async () => {
    seed();
    const res = await publish();
    expect(res.statusCode).toBe(200);
    const view = RulesVersionViewSchema.parse(bodyOf(res));
    expect(view).toMatchObject({
      version: '2027.2',
      status: 'published',
      state: 'scheduled',
      publishedAt: NOW.toISOString(),
      withFailures: false,
      rowVersion: 5,
    });
    expect(view.justification).toBeUndefined();
    expect(res.body).not.toContain(SECRET_SUB);

    expect(tx.commands).toHaveLength(1);
    const { token, items } = tx.commands[0]!;
    expect(token).toMatch(/^[0-9a-f]{36}$/);
    expect(items).toHaveLength(3);
    const [ver, cat, audit] = items as any[];
    expect(ver.Update.Key).toEqual({ PK: 'RULES#eu-internal', SK: 'VER#2027.0002' });
    expect(ver.Update.ConditionExpression).toBe(
      '#status = :draft AND #version = :v AND #sha = :sha AND #run.#rid = :runId',
    );
    expect(ver.Update.UpdateExpression).toContain('ADD #version :one');
    expect(ver.Update.UpdateExpression).not.toContain('#just');
    expect(ver.Update.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');
    expect(cat.Update.Key).toEqual({ PK: 'RULES#eu-internal', SK: 'CATALOG' });
    expect(cat.Update.UpdateExpression).toBe(
      'SET #pub = list_append(if_not_exists(#pub, :empty), :entry), #cv = #cv + :one, #ua = :now REMOVE #draft',
    );
    expect(cat.Update.ConditionExpression).toBe('#cv = :cv AND #draft.#vid = :id');
    expect(cat.Update.ExpressionAttributeValues[':cv']).toBe(3);
    expect(cat.Update.ExpressionAttributeValues[':entry'][0]).toMatchObject({
      versionId: '2027.2',
      sortKey: '2027.0002',
      effectiveFrom: '2027-01-01',
      publishedAt: NOW.toISOString(),
      engineMajor: 1,
      withFailures: false,
      runId: RUN_ID,
    });
    expect(audit.Put.TableName).toBe('audit');
    expect(audit.Put.Item).toMatchObject({
      action: 'rules.version_published',
      targetType: 'rules',
      targetId: 'eu-internal/2027.2',
      details: {
        pack: 'eu-internal',
        version: '2027.2',
        effectiveFrom: '2027-01-01',
        passed: '68',
        failed: '0',
        differs: '2',
        withFailures: 'false',
      },
    });
    expect(audit.Put.Item.details.justification).toBeUndefined();

    // applied: the catalogue lists it, no draft pointer (never NULL), +1 catalogVersion
    const cats = parseCatalogItem(db.catalog, 'eu-internal');
    expect(cats.published.map((e) => e.versionId)).toEqual(['2026.1', '2027.2']);
    expect(cats.draft).toBeNull();
    expect('draft' in db.catalog!).toBe(false);
    expect(db.catalog!.catalogVersion).toBe(4);
    expect(db.versions.get('VER#2027.0002')).toMatchObject({
      status: 'published',
      publishedByName: 'Rules editor',
      publishedRunId: RUN_ID,
      version: 5,
    });
    expect(tx.audits).toHaveLength(1);
  });

  it('[FR-201] [CL-24] logs RulesVersionPublished with ids and counts, never the justification or a name', async () => {
    seed(slow(), { ...goodRun, passed: 60, failed: 8 });
    const info = vi.spyOn(logger, 'info');
    const res = await publish({ runId: RUN_ID, justification: JUSTIFICATION });
    expect(res.statusCode).toBe(200);
    const entry = info.mock.calls.find(
      ([, extra]) => (extra as any)?.event === 'RulesVersionPublished',
    );
    expect(entry?.[1]).toMatchObject({
      packId: 'eu-internal',
      version: '2027.2',
      effectiveFrom: '2027-01-01',
      withFailures: true,
    });
    expect(JSON.stringify(info.mock.calls)).not.toContain(JUSTIFICATION);
    expect(JSON.stringify(info.mock.calls)).not.toContain(SECRET_NAME);
  });

  it('[US-068] with failures and a justification: published, the audit entry carries it, withFailures true', async () => {
    seed(slow(), { ...goodRun, passed: 60, failed: 8 });
    const res = await publish({ runId: RUN_ID, justification: JUSTIFICATION });
    expect(res.statusCode).toBe(200);
    const view = RulesVersionViewSchema.parse(bodyOf(res));
    expect(view.withFailures).toBe(true);
    expect(view.justification).toBe(JUSTIFICATION);
    const [ver, cat, audit] = tx.commands[0]!.items as any[];
    expect(ver.Update.UpdateExpression).toContain('#just = :just');
    expect(ver.Update.ExpressionAttributeValues[':just']).toBe(JUSTIFICATION);
    expect(cat.Update.ExpressionAttributeValues[':entry'][0].withFailures).toBe(true);
    expect(audit.Put.Item.details).toMatchObject({
      withFailures: 'true',
      failed: '8',
      justification: JUSTIFICATION,
    });
    expect(db.versions.get('VER#2027.0002')!.justification).toBe(JUSTIFICATION);
  });

  it('[US-068] a justification given without failures is ignored: it exists only with failures', async () => {
    seed();
    expect((await publish({ runId: RUN_ID, justification: JUSTIFICATION })).statusCode).toBe(200);
    const [ver, , audit] = tx.commands[0]!.items as any[];
    expect(ver.Update.UpdateExpression).not.toContain('#just');
    expect(audit.Put.Item.details.justification).toBeUndefined();
    expect(db.versions.get('VER#2027.0002')!.justification).toBeUndefined();
  });

  it('[US-068] [CL-21] the editor name recorded is the PROFILE display name', async () => {
    seed();
    ddb.on(GetCommand, { Key: { SK: 'PROFILE' } }).resolves({ Item: { displayName: ' Thomas ' } });
    expect((await publish()).statusCode).toBe(200);
    expect(db.versions.get('VER#2027.0002')!.publishedByName).toBe('Thomas');
  });

  it('[US-068] gate 4: failures without a justification: 400 justification_required, nothing written', async () => {
    seed(slow(), { ...goodRun, passed: 60, failed: 8 });
    const res = await publish();
    expect(res.statusCode).toBe(400);
    expect((bodyOf(res) as any).details.issues).toEqual([
      { path: ['body', 'justification'], code: 'justification_required' },
    ]);
    expect(tx.commands).toHaveLength(0);
  });

  it('[CL-21] a justification under 10 characters: 400 too_small, nothing written', async () => {
    seed(slow(), { ...goodRun, failed: 8 });
    const res = await publish({ runId: RUN_ID, justification: 'too short' });
    expect(res.statusCode).toBe(400);
    expect((bodyOf(res) as any).details.issues[0]).toMatchObject({
      path: ['body', 'justification'],
      code: 'too_small',
    });
    expect(tx.commands).toHaveLength(0);
  });

  describe('gate 1: the run', () => {
    it('[US-068] edited after the run (no latest run): 409 run_required', async () => {
      seed(verified, null);
      const res = await publish();
      expect(res.statusCode).toBe(409);
      expect(reason(res)).toBe('run_required');
      expect(tx.commands).toHaveLength(0);
    });

    it('[US-068] the run was on other content (checksum differs): 409 run_required', async () => {
      seed(verified, { ...goodRun, contentSha256: 'b'.repeat(64) });
      const res = await publish();
      expect(res.statusCode).toBe(409);
      expect(reason(res)).toBe('run_required');
    });

    it('[CL-21] not the latest run: 409 run_required', async () => {
      seed();
      const res = await publish({ runId: '01JH8Z3K6Q2W9V7R5T4N3M2P9Z' });
      expect(res.statusCode).toBe(409);
      expect(reason(res)).toBe('run_required');
    });

    it('[F-06] a run by another engine version than the deployed one: 409 run_required', async () => {
      seed(verified, { ...goodRun, engineVersion: '0.9.0' });
      const res = await publish();
      expect(res.statusCode).toBe(409);
      expect(reason(res)).toBe('run_required');
      seed(verified, { ...goodRun, engineVersion: undefined });
      expect(reason(await publish())).toBe('run_required');
      expect(tx.commands).toHaveLength(0);
    });

    it('[US-068] an end-to-end run then publish works, and an edit in between needs a new run', async () => {
      seed(slow(), null);
      const run = await call('POST', runsPath('2027.2'));
      expect(run.statusCode).toBe(201);
      const { runId, failed } = bodyOf(run) as any;
      expect(failed).toBeGreaterThan(0);
      tx.commands.length = 0;
      const refused = await publish({ runId });
      expect(refused.statusCode).toBe(400);
      expect(tx.commands).toHaveLength(0);
      expect((await publish({ runId, justification: JUSTIFICATION })).statusCode).toBe(200);
      expect(tx.commands).toHaveLength(1);
    });
  });

  describe('gate 2: engine compatibility', () => {
    it('[US-068] engineMajor 2: 409 engine_incompatible, nothing written', async () => {
      const c = structuredClone(verified) as any;
      c.engineMajor = 2;
      seed(c);
      const res = await publish();
      expect(res.statusCode).toBe(409);
      expect(reason(res)).toBe('engine_incompatible');
      expect(tx.commands).toHaveLength(0);
    });

    it('[CL-21] gates are ordered: a missing run is reported before incompatibility', async () => {
      const c = structuredClone(verified) as any;
      c.engineMajor = 2;
      seed(c, null);
      expect(reason(await publish())).toBe('run_required');
    });
  });

  describe('gate 3: every rule verified', () => {
    it('[US-068] a rule without lastVerified: 400 not_verified on its path, nothing written', async () => {
      seed(contentVerified('2026-10-01', { 'RULE-RAB-3': null, 'RULE-ECH-1': null }));
      const res = await publish();
      expect(res.statusCode).toBe(400);
      expect((bodyOf(res) as any).details.issues).toEqual([
        { path: ['content', 'rules', 'RULE-ECH-1', 'lastVerified'], code: 'not_verified' },
        { path: ['content', 'rules', 'RULE-RAB-3', 'lastVerified'], code: 'not_verified' },
      ]);
      expect(tx.commands).toHaveLength(0);
    });

    it('[CL-21] the seed (no rule verified) is unpublishable even with a run', async () => {
      seed(contentVerified(null));
      const res = await publish();
      expect(res.statusCode).toBe(400);
      expect((bodyOf(res) as any).details.issues).toHaveLength(12);
    });

    it('[CL-21] gate 3 comes before gate 4', async () => {
      seed(contentVerified('2026-10-01', { 'RULE-RAB-3': null }), { ...goodRun, failed: 3 });
      const issues = (bodyOf(await publish()) as any).details.issues as { code: string }[];
      expect(issues.map((i) => i.code)).toEqual(['not_verified']);
    });
  });

  describe('state and concurrency', () => {
    it('[US-068] publishing twice: the second answers 409 version_published, nothing written', async () => {
      seed();
      expect((await publish()).statusCode).toBe(200);
      tx.commands.length = 0;
      const again = await publish();
      expect(again.statusCode).toBe(409);
      expect(reason(again)).toBe('version_published');
      expect(tx.commands).toHaveLength(0);
    });

    it('[FR-202] a published item is never run, published or updated again by any route', async () => {
      seed();
      await publish();
      tx.commands.length = 0;
      expect((await call('POST', runsPath('2027.2'))).statusCode).toBe(409);
      expect((await publish()).statusCode).toBe(409);
      expect((await call('POST', runsPath('2026.1'))).statusCode).toBe(409);
      expect((await publish({ runId: RUN_ID }, IF_MATCH, publishPath('2026.1'))).statusCode).toBe(
        409,
      );
      expect(tx.commands).toHaveLength(0);
      expect((db.versions.get('VER#2027.0002') as any).status).toBe('published');
    });

    it('[FR-202] every update of a version item in a run or publication transaction is conditioned on the draft status', async () => {
      seed(verified, null);
      const run = bodyOf(await call('POST', runsPath('2027.2'))) as any;
      await publish({ runId: run.runId });
      const updates = tx.commands
        .flatMap((c) => c.items)
        .filter((i) =>
          (i as { Update?: { Key: { SK: string } } }).Update?.Key.SK.startsWith('VER#'),
        );
      expect(updates).toHaveLength(2);
      for (const u of updates as any[]) {
        expect(u.Update.ConditionExpression).toContain('#status = :draft');
      }
    });

    it('[FR-200] an unknown or discarded draft: 409 draft_not_found', async () => {
      addVersions(db, [makePublished('2026.1', '2026-04-22', verified)]);
      const res = await publish();
      expect(res.statusCode).toBe(409);
      expect(reason(res)).toBe('draft_not_found');
    });

    it('[CL-18] a missing If-Match: 400 required on the header; a malformed one: invalid_format', async () => {
      seed();
      const missing = await publish({ runId: RUN_ID }, {});
      expect(missing.statusCode).toBe(400);
      expect((bodyOf(missing) as any).details.issues[0]).toEqual({
        path: ['header', 'If-Match'],
        code: 'required',
      });
      const bad = await publish({ runId: RUN_ID }, { 'if-match': 'four' });
      expect((bodyOf(bad) as any).details.issues[0].code).toBe('invalid_format');
      expect(tx.commands).toHaveLength(0);
    });

    it('[CL-18] a stale If-Match: 409 VERSION_CONFLICT with the current draft, nothing written', async () => {
      seed();
      const res = await publish({ runId: RUN_ID }, { 'if-match': '"v3"' });
      expect(res.statusCode).toBe(409);
      const err = bodyOf(res) as any;
      expect(err.code).toBe('VERSION_CONFLICT');
      expect(err.details.current).toMatchObject({ version: '2027.2', rowVersion: 4 });
      expect(tx.commands).toHaveLength(0);
    });

    it('[F-05] the run changes between the read and the transaction: 409 run_required', async () => {
      seed();
      tx.failures.push(() => {
        const other = makeDraft('2027.2', verified, {
          latestRun: {
            ...goodRun,
            runId: '01JH8Z3K6Q2W9V7R5T4N3M2P8Y',
            contentSha256: 'c'.repeat(64),
          },
        });
        return canceled([
          { code: 'ConditionalCheckFailed', item: other.item },
          { code: 'None' },
          { code: 'None' },
        ]);
      });
      const res = await publish();
      expect(res.statusCode).toBe(409);
      expect(reason(res)).toBe('run_required');
    });

    it('[F-05] a stale catalogue is re-read and the request rebuilt with a new token, then published', async () => {
      seed();
      tx.failures.push(() => {
        db.catalog!.catalogVersion = 4; // another catalogue write (a verification) landed
        return canceled([{ code: 'None' }, { code: 'ConditionalCheckFailed' }, { code: 'None' }]);
      });
      const res = await publish();
      expect(res.statusCode).toBe(200);
      expect(tx.commands).toHaveLength(2);
      const [a, b] = tx.commands;
      expect(a!.token).not.toBe(b!.token);
      expect((a!.items[1] as any).Update.ExpressionAttributeValues[':cv']).toBe(3);
      expect((b!.items[1] as any).Update.ExpressionAttributeValues[':cv']).toBe(4);
      expect(db.catalog!.catalogVersion).toBe(5);
    });

    it('[F-05] a catalogue that keeps moving: 503 after 3 attempts', async () => {
      seed();
      const stale = () =>
        canceled([{ code: 'None' }, { code: 'ConditionalCheckFailed' }, { code: 'None' }]);
      tx.failures.push(stale, stale, stale);
      const res = await publish();
      expect(res.statusCode).toBe(503);
      expect(tx.commands).toHaveLength(3);
      expect(parseCatalogItem(db.catalog, 'eu-internal').draft?.versionId).toBe('2027.2');
    });

    it('[F-07] a lost response is retried with the identical request and token', async () => {
      seed();
      tx.failures.push(
        canceled([{ code: 'TransactionConflict' }, { code: 'None' }, { code: 'None' }]),
      );
      const res = await publish();
      expect(res.statusCode).toBe(200);
      expect(tx.commands).toHaveLength(2);
      expect(tx.commands[0]!.token).toBe(tx.commands[1]!.token);
      expect(tx.commands[0]!.items).toEqual(tx.commands[1]!.items);
    });

    it('[FR-152] stored content that fails its checksum: 503, nothing written', async () => {
      seed();
      db.versions.get('VER#2027.0002')!.contentSha256 = 'a'.repeat(64);
      expect((await publish()).statusCode).toBe(503);
      expect(tx.commands).toHaveLength(0);
    });
  });

  describe('access', () => {
    it('[CL-25] support only and non-staff get 404; admin may publish', async () => {
      seed();
      for (const groups of [['support'], []]) {
        setupRulesTest(groups);
        process.env.AUDIT_TABLE_NAME = 'audit';
        expect(
          (
            await call('POST', publishPath('2027.2'), {
              body: { runId: RUN_ID },
              headers: IF_MATCH,
              claimGroups: groups,
            })
          ).statusCode,
        ).toBe(404);
      }
      expect(tx.commands).toHaveLength(0);
      setupRulesTest(['admin']);
      process.env.AUDIT_TABLE_NAME = 'audit';
      expect((await publish()).statusCode).toBe(200);
    });

    it('[CL-21] a body with an unknown key or a malformed run id: 400', async () => {
      seed();
      expect((await publish({ runId: RUN_ID, extra: 1 })).statusCode).toBe(400);
      expect((await publish({ runId: 'x' })).statusCode).toBe(400);
      expect(tx.commands).toHaveLength(0);
    });
  });

  describe('catalogue overlay pruning', () => {
    const published = (id: string, from: string) => ({
      versionId: id,
      sortKey: id,
      effectiveFrom: from,
      publishedAt: `${from}T08:00:00.000Z`,
      contentSha256: 'a'.repeat(64),
    });

    it('[D12] overlay entries of versions superseded for more than 24 months are pruned', () => {
      const catalog = parseCatalogItem(
        {
          published: [
            published('2024.1', '2024-01-01'),
            published('2025.1', '2025-01-01'),
            published('2026.1', '2026-04-22'),
          ],
          verification: {
            '2024.1': { 'RULE-RAB-3': { date: '2024-02-01' } },
            '2025.1': { 'RULE-RAB-3': { date: '2025-02-01' } },
            '2026.1': { 'RULE-RAB-3': { date: '2026-05-01' } },
          },
          catalogVersion: 3,
        },
        'eu-internal',
      );
      // 2024.1 was superseded on 2025-01-01 (+24 months = 2027-01-01); 2025.1 on 2026-04-22
      expect(overlayIdsToPrune(catalog, catalog.published, '2026-12-26')).toEqual([]);
      expect(overlayIdsToPrune(catalog, catalog.published, '2027-01-02')).toEqual(['2024.1']);
      expect(overlayIdsToPrune(catalog, catalog.published, '2028-05-01')).toEqual([
        '2024.1',
        '2025.1',
      ]);
    });

    it('[D12] a large catalogue is pruned in the same update (REMOVE of the overlay paths)', async () => {
      seed();
      const filler: Record<string, unknown> = {};
      for (let i = 0; i < 400; i += 1) {
        filler[`RULE-X-${String(i)}`] = {
          date: '2024-02-01',
          source: 'x'.repeat(200),
          byName: 'y'.repeat(80),
        };
      }
      db.catalog = {
        ...db.catalog!,
        published: [...(db.catalog!.published as Record<string, unknown>[])].map((e) => e),
        verification: { '2023.1': filler },
      };
      (db.catalog.published as any[]).unshift(
        published('2023.1', '2023-01-01'),
        published('2024.1', '2024-01-01'),
      );
      const res = await publish();
      expect(res.statusCode).toBe(200);
      const cat = (tx.commands[0]!.items[1] as any).Update;
      expect(cat.UpdateExpression).toContain('REMOVE #draft, #ver.#o0');
      expect(cat.ExpressionAttributeNames['#o0']).toBe('2023.1');
      expect(cat.ExpressionAttributeNames['#ver']).toBe('verification');
      expect((db.catalog.verification as Record<string, unknown>)['2023.1']).toBeUndefined();
    });
  });
});
