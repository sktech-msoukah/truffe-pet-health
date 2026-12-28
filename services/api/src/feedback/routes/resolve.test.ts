// `POST /v1/admin/feedback/{userId}/{feedbackId}/resolve` [US-072] [FR-212] [FR-194] [NFR-013] [NFR-014] [NFR-020] (CL-22, CL-23).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- untyped mock inputs and bodies */
import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canceled } from '../../imports/routes/test-helpers.ts';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  FB,
  NOW,
  REPORTER,
  SUB,
  auditItemsOf,
  feedbackItem,
  ifMatch,
  itemPath,
  makeFeedbackCall,
  profile,
  reportItem,
  serveFeedback,
  setupFeedbackTest,
  teardownFeedbackTest,
} from '../test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeFeedbackCall(handler);
const RESOLVE = `${itemPath()}/resolve`;
const txs = () => ddb.commandCalls(TransactWriteCommand);
const audits = () => auditItemsOf([], txs());
const resolved = (over: Record<string, unknown> = {}) =>
  feedbackItem({
    GSI2PK: 'FEEDBACK#resolved',
    status: 'resolved',
    resolvedAt: '2026-12-21T08:00:00.000Z',
    resolvedBy: SUB,
    expiresAt: 1830528000,
    version: 2,
    ...over,
  });
const post = (headers: Record<string, string> = ifMatch(1), path = RESOLVE) =>
  call('POST', path, { headers });

beforeEach(() => {
  ddb.reset();
  setupFeedbackTest(['support']);
  serveFeedback(ddb, [profile(), reportItem()]);
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownFeedbackTest();
});

describe('POST /v1/admin/feedback/{userId}/{feedbackId}/resolve', () => {
  it('[FR-212] resolves in one transaction (Update with version and status conditions + audit Put) and ends the permission', async () => {
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"v2"');
    expect(bodyOf(res)).toMatchObject({
      status: 'resolved',
      resolvedAt: NOW.toISOString(),
      resolvedBy: SUB,
      pagePermission: { state: 'ended' },
      canResolve: false,
      canViewPage: false,
      version: 2,
    });
    expect(txs()).toHaveLength(1);
    const items = (txs()[0]!.args[0].input as any).TransactItems;
    expect(items).toHaveLength(2);
    const update = items[0].Update;
    expect(update.TableName).toBe('main');
    expect(update.Key).toEqual({ PK: `USER#${REPORTER}`, SK: `FEEDBACK#${FB}` });
    expect(update.UpdateExpression).toContain('REMOVE #permission');
    expect(update.UpdateExpression).toContain('ADD #version :one');
    expect(update.ConditionExpression).toBe('#version = :v AND #status = :open');
    expect(update.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');
    expect(update.ExpressionAttributeValues).toMatchObject({
      ':resolved': 'resolved',
      ':open': 'open',
      ':v': 1,
      ':by': SUB,
      ':gsi2pk': 'FEEDBACK#resolved',
      ':exp': Math.floor(NOW.getTime() / 1000) + 365 * 86_400,
    });
    expect(items[1].Put.TableName).toBe('audit');
    expect(items[1].Put.ConditionExpression).toBe('attribute_not_exists(#pk)');
  });

  it('[FR-194] writes exactly one feedback.resolved entry with the category and no text', async () => {
    await post();
    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({
      action: 'feedback.resolved',
      actorId: SUB,
      actorRoles: ['support'],
      targetType: 'feedback',
      targetId: `${REPORTER}/${FB}`,
      details: { category: 'extraction_problem' },
    });
    expect(JSON.stringify(audits()[0])).not.toContain('lot');
  });

  it('[FR-212] admin may resolve; a rules editor gets 404 and nothing is written', async () => {
    setupFeedbackTest(['admin']);
    expect((await post()).statusCode).toBe(200);
    setupFeedbackTest(['rules-editor']);
    ddb.resetHistory();
    expect((await post()).statusCode).toBe(404);
    expect(txs()).toHaveLength(0);
  });

  it('[FR-212] If-Match is required (400 on the header) and malformed ids are 400', async () => {
    const missing = await post({});
    expect(missing.statusCode).toBe(400);
    expect((bodyOf(missing) as any).details.issues[0]).toMatchObject({
      path: ['header', 'If-Match'],
      code: 'required',
    });
    expect((await post(ifMatch(1), `${itemPath('nope')}/resolve`)).statusCode).toBe(400);
    expect(txs()).toHaveLength(0);
  });

  it('[FR-212] an already resolved report is a 200 replay with the stored report and no second audit entry', async () => {
    serveFeedback(ddb, [profile(), resolved()]);
    const res = await post(ifMatch(1));
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({
      status: 'resolved',
      resolvedAt: '2026-12-21T08:00:00.000Z',
      version: 2,
    });
    expect(txs()).toHaveLength(0);
  });

  it('[FR-212] two staff resolving at the same time: one wins, the other gets the resolved report, one audit entry', async () => {
    const store = serveFeedback(ddb, [profile(), reportItem()]);
    const key = `USER#${REPORTER}|FEEDBACK#${FB}`;
    const written: unknown[] = [];
    ddb.on(TransactWriteCommand).callsFake((input: any) => {
      const current = store.get(key)!;
      if (
        current.status !== 'open' ||
        current.version !== input.TransactItems[0].Update.ExpressionAttributeValues[':v']
      ) {
        throw canceled([{ code: 'ConditionalCheckFailed', item: current }, { code: 'None' }]);
      }
      store.set(key, {
        ...current,
        status: 'resolved',
        resolvedAt: NOW.toISOString(),
        resolvedBy: SUB,
        version: 2,
      });
      written.push(input.TransactItems[1].Put.Item);
      return {};
    });
    const [a, b] = await Promise.all([post(), post()]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(txs()).toHaveLength(2);
    expect(written).toHaveLength(1);
    expect(bodyOf(a)).toMatchObject({ status: 'resolved', version: 2 });
    expect(bodyOf(b)).toMatchObject({ status: 'resolved', version: 2 });
  });

  it('[FR-212] the old item of the failed condition decides without a re-read: resolved -> 200, other version -> 409, absent -> 404', async () => {
    const reads = () =>
      ddb.calls().filter((c) => c.args[0].constructor.name === 'GetCommand').length;
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'ConditionalCheckFailed', item: resolved() }, { code: 'None' }]));
    const replay = await post();
    expect(replay.statusCode).toBe(200);
    const readsAfterFirst = reads();

    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'ConditionalCheckFailed', item: feedbackItem({ version: 3 }) },
          { code: 'None' },
        ]),
      );
    const conflict = await post();
    expect(conflict.statusCode).toBe(409);
    expect((bodyOf(conflict) as any).details.current).toMatchObject({ version: 3, status: 'open' });
    // each call has exactly one read (the category), none after the cancellation
    expect(reads()).toBe(readsAfterFirst * 2);

    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    expect((await post()).statusCode).toBe(404);
  });

  it('[FR-212] a stale If-Match is 409 VERSION_CONFLICT with the current report, before any write', async () => {
    serveFeedback(ddb, [profile(), reportItem({ version: 3 })]);
    const res = await post(ifMatch(1));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { version: 3 } },
    });
    expect(txs()).toHaveLength(0);
  });

  it('[FR-212] an unknown report is 404', async () => {
    serveFeedback(ddb, [profile()]);
    expect((await post()).statusCode).toBe(404);
    expect(txs()).toHaveLength(0);
  });

  it('[NFR-014] a transaction conflict is retried with the identical items (same audit entry), then succeeds', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(canceled([{ code: 'TransactionConflict' }, { code: 'None' }]))
      .resolves({});
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(txs()).toHaveLength(2);
    const [first, second] = txs().map(
      (c) => (c.args[0].input as { TransactItems?: unknown }).TransactItems,
    );
    expect(second).toEqual(first);
    expect(audits().length).toBe(2);
    expect(audits()[0]!.auditId).toBe(audits()[1]!.auditId);
  });

  it('[NFR-014] a persistent conflict, or a failed audit item, is a 503 and never an audit-less success', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'TransactionConflict' }, { code: 'None' }]));
    const conflict = await post();
    expect(conflict.statusCode).toBe(503);
    expect(Number(conflict.headers['retry-after'])).toBeGreaterThan(0);
    expect(txs()).toHaveLength(3);
    ddb.resetHistory();
    ddb.on(TransactWriteCommand).rejects(canceled([{ code: 'None' }, { code: 'ValidationError' }]));
    expect((await post()).statusCode).toBe(503);
  });
});
