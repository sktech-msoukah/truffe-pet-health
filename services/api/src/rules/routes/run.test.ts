// `POST /v1/admin/rules/drafts/{version}/runs` (009 CL-20, CL-26; D9) [US-068] [FR-201] [FR-194] [NFR-011] [NFR-013].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- untyped mock bodies */
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ENGINE_VERSION, runReferenceCases } from '@truffe-pet-health/rules-engine';
import { RunResultSchema } from '@truffe-pet-health/shared/api/rules';
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canceled } from '../../imports/routes/test-helpers.ts';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import { bundledReferenceCases } from '../reference-cases.ts';
import {
  callWithBody,
  installTransactions,
  newTxWorld,
  type TxWorld,
} from './run-publish.test-helpers.ts';
import {
  NOW,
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
const at = (v: string) => `/v1/admin/rules/drafts/${v}/runs`;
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
  expectAllCommandsSafe(ddb);
  teardownRulesTest();
});

const verified = contentVerified('2026-10-01');

/** The draft content with a longer waiting period: day-21 cases fail and several results differ. */
const slowDraft = (): Record<string, unknown> => {
  const c = structuredClone(verified) as any;
  c.rules['RULE-RAB-3'].params.waitingDays = 30;
  return c as Record<string, unknown>;
};

function seed(content: Record<string, unknown> = verified, publishedBase = true): void {
  const draft = makeDraft('2027.2', content);
  if (publishedBase) {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)], { draft: draft.pointer });
  } else {
    db.catalog = {
      PK: 'RULES#eu-internal',
      SK: 'CATALOG',
      packId: 'eu-internal',
      published: [],
      usedVersions: ['2027.2'],
      verification: {},
      catalogVersion: 1,
      draft: draft.pointer,
    };
  }
  db.versions.set(String(draft.item.SK), draft.item);
}

const localRun = (draft: Record<string, unknown>, base: Record<string, unknown> | undefined) =>
  runReferenceCases(
    { ...draft, effectiveFrom: '2027-01-01' } as unknown as RulesVersionContent,
    bundledReferenceCases(),
    base === undefined
      ? undefined
      : ({ ...base, effectiveFrom: '2026-04-22' } as unknown as RulesVersionContent),
  );

describe('POST /v1/admin/rules/drafts/{version}/runs', () => {
  it('[FR-201] runs the cases on the draft and the version in force: counts equal a local engine run', async () => {
    const draft = slowDraft();
    seed(draft);
    const res = await call('POST', at('2027.2'));
    expect(res.statusCode).toBe(201);
    const body = RunResultSchema.parse(bodyOf(res));
    const local = localRun(draft, verified);
    expect(body.comparedWith).toBe('2026.1');
    expect(body.engineVersion).toBe(ENGINE_VERSION);
    expect(body.total).toBeGreaterThanOrEqual(48);
    expect(body.passed + body.failed).toBe(body.total);
    expect([body.passed, body.failed, body.differs]).toEqual([
      local.passed,
      local.failed,
      local.differs,
    ]);
    expect(body.failed).toBeGreaterThanOrEqual(1);
    expect(body.differs).toBeGreaterThanOrEqual(1);
    expect(body.results).toHaveLength(body.total);
    expect(body.results.find((r) => r.status === 'failed')?.actual).toBeDefined();
    expect(body.contentSha256).toBe(db.versions.get('VER#2027.0002')!.contentSha256);
    expect(res.body).not.toContain(SECRET_SUB);
  });

  it('[FR-201] nothing published: no comparison, differs is 0', async () => {
    seed(verified, false);
    const body = RunResultSchema.parse(bodyOf(await call('POST', at('2027.2'))));
    expect(body.comparedWith).toBeNull();
    expect(body.differs).toBe(0);
    expect(body.failed).toBe(0);
  });

  it('[FR-201] [FR-194] one 3-item transaction: RUN put, latestRun update without a version bump, audit put', async () => {
    seed(slowDraft());
    const res = await call('POST', at('2027.2'));
    const body = RunResultSchema.parse(bodyOf(res));
    expect(tx.commands).toHaveLength(1);
    const { token, items } = tx.commands[0]!;
    expect(token).toMatch(/^[0-9a-f]{36}$/);
    expect(items).toHaveLength(3);
    const [run, ver, audit] = items as any[];
    expect(run.Put.TableName).toBe('main');
    expect(run.Put.Item).toMatchObject({
      PK: 'RULES#eu-internal',
      SK: `RUN#2027.0002#${NOW.toISOString()}#${body.runId}`,
      entityType: 'ReferenceCaseRun',
      runId: body.runId,
      draftVersion: '2027.2',
      comparedWith: '2026.1',
      engineVersion: ENGINE_VERSION,
      by: expect.any(String),
    });
    expect(run.Put.Item.resultsGz).toBeInstanceOf(Uint8Array);
    expect(run.Put.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(ver.Update.Key).toEqual({ PK: 'RULES#eu-internal', SK: 'VER#2027.0002' });
    expect(ver.Update.UpdateExpression).toBe('SET #run = :run');
    expect(ver.Update.UpdateExpression).not.toContain('ADD');
    expect(ver.Update.ConditionExpression).toBe('#status = :draft AND #sha = :sha');
    expect(ver.Update.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');
    expect(ver.Update.ExpressionAttributeValues[':run']).toMatchObject({
      runId: body.runId,
      contentSha256: body.contentSha256,
      engineVersion: ENGINE_VERSION,
      total: body.total,
      failed: body.failed,
      differs: body.differs,
    });
    expect(audit.Put.TableName).toBe('audit');
    expect(audit.Put.Item).toMatchObject({
      action: 'rules.cases_run',
      targetType: 'rules',
      targetId: 'eu-internal/2027.2',
      details: { runId: body.runId, failed: String(body.failed), passed: String(body.passed) },
    });
    // applied: the draft carries the run, `version` untouched (the editor's If-Match stays valid)
    const stored = db.versions.get('VER#2027.0002')!;
    expect((stored.latestRun as any).runId).toBe(body.runId);
    expect(stored.version).toBe(4);
    expect(tx.runs).toHaveLength(1);
    expect(tx.audits).toHaveLength(1);
  });

  it('[CL-25] support only and non-staff get 404, nothing is read or written', async () => {
    seed();
    for (const groups of [['support'], []]) {
      setupRulesTest(groups);
      process.env.AUDIT_TABLE_NAME = 'audit';
      expect((await call('POST', at('2027.2'), { claimGroups: groups })).statusCode).toBe(404);
    }
    expect(tx.commands).toHaveLength(0);
  });

  it('[FR-202] a published version is never run: 409 version_published, nothing written', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)]);
    const res = await call('POST', at('2026.1'));
    expect(res.statusCode).toBe(409);
    expect((bodyOf(res) as any).details.reason).toBe('version_published');
    expect(tx.commands).toHaveLength(0);
  });

  it('[FR-200] an unknown or discarded draft: 409 draft_not_found, nothing written', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', verified)]);
    const res = await call('POST', at('2027.2'));
    expect(res.statusCode).toBe(409);
    expect((bodyOf(res) as any).details.reason).toBe('draft_not_found');
    expect(tx.commands).toHaveLength(0);
  });

  it('[CL-18] an invalid version id in the path: 400, nothing read', async () => {
    const res = await call('POST', at('not-a-version'));
    expect(res.statusCode).toBe(400);
    expect(tx.commands).toHaveLength(0);
  });

  it('[FR-201] content edited during the run: 409 VERSION_CONFLICT with the current draft, nothing stored', async () => {
    seed(slowDraft());
    tx.failures.push(() => {
      // the editor's save lands between the read and the transaction: other content, version 5, no latest run
      const edited = makeDraft('2027.2', verified, { version: 5 });
      db.versions.set('VER#2027.0002', edited.item);
      return canceled([
        { code: 'None' },
        { code: 'ConditionalCheckFailed', item: edited.item },
        { code: 'None' },
      ]);
    });
    const res = await call('POST', at('2027.2'));
    expect(res.statusCode).toBe(409);
    const err = bodyOf(res) as any;
    expect(err.code).toBe('VERSION_CONFLICT');
    expect(err.details.current).toMatchObject({
      version: '2027.2',
      status: 'draft',
      rowVersion: 5,
    });
    expect(db.versions.get('VER#2027.0002')!.latestRun).toBeUndefined();
    expect(tx.runs).toHaveLength(0);
    expect(tx.audits).toHaveLength(0);
  });

  it('[FR-202] the draft was published meanwhile: 409 version_published', async () => {
    seed();
    tx.failures.push(
      canceled([
        { code: 'None' },
        { code: 'ConditionalCheckFailed', item: { status: 'published' } },
        { code: 'None' },
      ]),
    );
    const res = await call('POST', at('2027.2'));
    expect(res.statusCode).toBe(409);
    expect((bodyOf(res) as any).details.reason).toBe('version_published');
  });

  it('[BUG-T038-2] two runs of the same instant both succeed: the run id is part of the RUN key', async () => {
    seed();
    const first = await call('POST', at('2027.2'));
    const second = await call('POST', at('2027.2'));
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    expect(tx.runs).toHaveLength(2);
    expect(new Set(tx.runs.map((r) => r.SK)).size).toBe(2);
    expect(tx.runs.every((r) => String(r.SK).startsWith('RUN#2027.0002#'))).toBe(true);
  });

  it('[BUG-T038-2] [CL-21] an engine major the deploy does not know: 409 engine_incompatible, nothing written', async () => {
    const c = structuredClone(verified) as any;
    c.engineMajor = 2;
    seed(c as Record<string, unknown>);
    const res = await call('POST', at('2027.2'));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'engine_incompatible' },
    });
    expect(tx.commands).toHaveLength(0);
    expect(db.versions.get('VER#2027.0002')!.latestRun).toBeUndefined();
  });

  it('[F-10] a throttled transaction is retried with the same token, then 503', async () => {
    seed();
    const throttled = () =>
      canceled([{ code: 'ThrottlingError' }, { code: 'None' }, { code: 'None' }]);
    tx.failures.push(throttled(), throttled(), throttled());
    const res = await call('POST', at('2027.2'));
    expect(res.statusCode).toBe(503);
    expect(tx.commands).toHaveLength(3);
    expect(new Set(tx.commands.map((c) => c.token)).size).toBe(1);
    // one retry then success: the same request, a success
    tx.commands.length = 0;
    tx.failures.push(throttled());
    expect((await call('POST', at('2027.2'))).statusCode).toBe(201);
    expect(new Set(tx.commands.map((c) => c.token)).size).toBe(1);
    expect(tx.commands).toHaveLength(2);
  });

  it('[FR-152] stored content that fails its checksum: 503, nothing written', async () => {
    seed();
    db.versions.get('VER#2027.0002')!.contentSha256 = 'a'.repeat(64);
    expect((await call('POST', at('2027.2'))).statusCode).toBe(503);
    expect(tx.commands).toHaveLength(0);
  });

  it('[FR-202] [CR-03] a non-canonical id (2027.02) is 404, not 409 draft_not_found; a canonical unknown id stays 409', async () => {
    seed();
    expect((await call('POST', at('2027.02'))).statusCode).toBe(404);
    expect(tx.commands).toHaveLength(0);
    expect((await call('POST', at('2027.9'))).statusCode).toBe(409);
  });

  it('[NFR-011] over 30 runs per hour per account: 429 with Retry-After, nothing run', async () => {
    seed();
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => ({
      Attributes: { count: input.Key.PK.includes('rules-run-sub') ? 31 : 1 },
    }));
    const res = await call('POST', at('2027.2'));
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(tx.commands).toHaveLength(0);
  });
});
