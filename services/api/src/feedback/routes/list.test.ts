// `GET /v1/admin/feedback` [US-072] [FR-212] [NFR-013] [NFR-010] (CL-20; D13, AP-42).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- untyped mock inputs and bodies */
import { BatchGetCommand, DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  FB,
  FB2,
  FB3,
  NOW,
  REPORTER,
  feedbackItem,
  idsOf,
  makeFeedbackCall,
  profile,
  reportItem,
  serveFeedback,
  setupFeedbackTest,
  teardownFeedbackTest,
} from '../test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeFeedbackCall(handler);
const LIST = '/v1/admin/feedback';
const indexCalls = () =>
  ddb
    .commandCalls(QueryCommand)
    .map((c) => c.args[0].input)
    .filter((i) => i.IndexName === 'GSI2');
const batchCalls = () => ddb.commandCalls(BatchGetCommand);

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const idOf = (i: number): string =>
  `01JH8Z3K6Q2W9V7R5T4N${CROCKFORD[(i >> 10) & 31]}${CROCKFORD[(i >> 5) & 31]}${CROCKFORD[i & 31]}`.padEnd(
    26,
    '0',
  );
const at = (i: number): string => new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString();

beforeEach(() => {
  ddb.reset();
  setupFeedbackTest(['support']);
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownFeedbackTest();
});

describe('GET /v1/admin/feedback', () => {
  it('[FR-212] lists the open reports newest first with summaries and one BatchGetItem', async () => {
    serveFeedback(ddb, [
      profile(),
      feedbackItem({ __id: FB, createdAt: '2026-12-20T08:00:00.000Z', text: 'x'.repeat(300) }),
      reportItem({ __id: FB2, createdAt: '2026-12-22T08:00:00.000Z' }),
      feedbackItem({ __id: FB3, createdAt: '2026-12-21T08:00:00.000Z', status: 'resolved' }),
    ]);
    const res = await call('GET', LIST);
    expect(res.statusCode).toBe(200);
    const page = bodyOf(res) as any;
    expect(idsOf(page)).toEqual([FB2, FB]);
    expect(page.items[0]).toMatchObject({
      userId: REPORTER,
      category: 'extraction_problem',
      status: 'open',
      hasImportRef: true,
      pagePermission: { state: 'active', until: '2027-01-19T08:00:00.000Z' },
    });
    expect(page.items[1].textPreview).toHaveLength(120);
    expect(JSON.stringify(page)).not.toContain('email');
    expect(page.nextCursor).toBeUndefined();
    expect(indexCalls()).toHaveLength(1);
    expect(indexCalls()[0]).toMatchObject({ Limit: 20, ScanIndexForward: false });
    expect(batchCalls()).toHaveLength(1);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('[FR-212] status=resolved reads the other partition; an empty inbox needs no BatchGetItem', async () => {
    serveFeedback(ddb, [
      profile(),
      feedbackItem({ status: 'resolved', resolvedAt: '2026-12-21T08:00:00.000Z' }),
    ]);
    const resolved = await call('GET', LIST, { query: { status: 'resolved' } });
    expect((bodyOf(resolved) as any).items).toHaveLength(1);
    expect((bodyOf(resolved) as any).items[0].resolvedAt).toBe('2026-12-21T08:00:00.000Z');
    ddb.resetHistory();
    serveFeedback(ddb, [profile()]);
    const empty = await call('GET', LIST);
    expect((bodyOf(empty) as any).items).toEqual([]);
    expect(batchCalls()).toHaveLength(0);
  });

  it('[FR-212] drops purged, expired and status-mismatched items (GSI2 lag after a resolve)', async () => {
    const store = serveFeedback(ddb, [
      profile(),
      feedbackItem({ __id: FB, createdAt: '2026-12-20T08:00:00.000Z' }),
      feedbackItem({ __id: FB2, createdAt: '2026-12-21T08:00:00.000Z' }),
      feedbackItem({ __id: FB3, createdAt: '2026-12-22T08:00:00.000Z' }),
    ]);
    // FB2 was resolved but its index entry still says open; FB3 was purged; FB is expired
    store.set(`USER#${REPORTER}|FEEDBACK#${FB2}`, {
      ...store.get(`USER#${REPORTER}|FEEDBACK#${FB2}`)!,
      status: 'resolved',
    });
    store.delete(`USER#${REPORTER}|FEEDBACK#${FB3}`);
    store.set(`USER#${REPORTER}|FEEDBACK#${FB}`, {
      ...store.get(`USER#${REPORTER}|FEEDBACK#${FB}`)!,
      expiresAt: Math.floor(NOW.getTime() / 1000) - 1,
    });
    const res = await call('GET', LIST);
    expect((bodyOf(res) as any).items).toEqual([]);
  });

  it('[FR-212] paginates with a signed cursor: no duplicates and a stable order', async () => {
    serveFeedback(ddb, [
      profile(),
      ...[0, 1, 2, 3, 4].map((i) => feedbackItem({ __id: idOf(i), createdAt: at(i) })),
    ]);
    const first = bodyOf(await call('GET', LIST, { query: { limit: '2' } })) as any;
    expect(idsOf(first)).toEqual([idOf(4), idOf(3)]);
    expect(first.nextCursor).toMatch(/^[\w-]+\.[\w-]+$/);
    const second = bodyOf(
      await call('GET', LIST, { query: { limit: '2', cursor: first.nextCursor } }),
    ) as any;
    expect(idsOf(second)).toEqual([idOf(2), idOf(1)]);
    const third = bodyOf(
      await call('GET', LIST, { query: { limit: '2', cursor: second.nextCursor } }),
    ) as any;
    expect(idsOf(third)).toEqual([idOf(0)]);
  });

  it('[NFR-010] a tampered cursor and a cursor of another status or category are 400 INVALID_CURSOR', async () => {
    serveFeedback(ddb, [
      profile(),
      ...[0, 1, 2].map((i) => feedbackItem({ __id: idOf(i), createdAt: at(i) })),
    ]);
    const first = bodyOf(await call('GET', LIST, { query: { limit: '1' } })) as any;
    const tampered = `${first.nextCursor as string}x`;
    for (const query of [
      { cursor: tampered },
      { cursor: first.nextCursor, status: 'resolved' },
      { cursor: first.nextCursor, category: 'bug' },
    ]) {
      const res = await call('GET', LIST, { query });
      expect(res.statusCode).toBe(400);
      expect((bodyOf(res) as any).code).toBe('INVALID_CURSOR');
    }
  });

  it('[FR-212] a category filter matches on the index keys: Limit 100, at most 3 index calls, BatchGet of matches only', async () => {
    const bugs = Array.from({ length: 350 }, (_, i) =>
      feedbackItem({ __id: idOf(10 + i), category: 'bug', createdAt: at(1000 + i) }),
    );
    const ideas = [0, 1, 2].map((i) =>
      feedbackItem({ __id: idOf(i), category: 'idea', createdAt: at(i) }),
    );
    serveFeedback(ddb, [profile(), ...bugs, ...ideas]);
    const first = await call('GET', LIST, { query: { category: 'idea' } });
    expect(indexCalls()).toHaveLength(3);
    expect(indexCalls().every((q) => q.Limit === 100)).toBe(true);
    // 300 keys examined, no match yet: an empty page with a cursor, and no base read at all
    expect((bodyOf(first) as any).items).toEqual([]);
    expect(batchCalls()).toHaveLength(0);
    const cursor = (bodyOf(first) as any).nextCursor as string;
    expect(cursor).toBeTruthy();
    ddb.resetHistory();
    const second = await call('GET', LIST, { query: { category: 'idea', cursor } });
    expect(idsOf(bodyOf(second))).toEqual([idOf(2), idOf(1), idOf(0)]);
    expect((bodyOf(second) as any).nextCursor).toBeUndefined();
    expect(batchCalls()).toHaveLength(1);
    const keys = (batchCalls()[0]!.args[0].input.RequestItems as any).main.Keys;
    expect(keys).toHaveLength(3);
  });

  it('[FR-212] stops at the limit inside an index page and continues after the last match', async () => {
    serveFeedback(ddb, [
      profile(),
      ...[0, 1, 2, 3, 4, 5].map((i) =>
        feedbackItem({ __id: idOf(i), category: i % 2 === 0 ? 'bug' : 'idea', createdAt: at(i) }),
      ),
    ]);
    const first = bodyOf(
      await call('GET', LIST, { query: { category: 'bug', limit: '2' } }),
    ) as any;
    expect(idsOf(first)).toEqual([idOf(4), idOf(2)]);
    const second = bodyOf(
      await call('GET', LIST, { query: { category: 'bug', limit: '2', cursor: first.nextCursor } }),
    ) as any;
    expect(idsOf(second)).toEqual([idOf(0)]);
    expect(second.nextCursor).toBeUndefined();
  });

  it('[FR-212] a rules editor alone is forced to rule_error and sees no other category', async () => {
    setupFeedbackTest(['rules-editor']);
    serveFeedback(ddb, [
      profile(),
      feedbackItem({ __id: FB, category: 'idea', createdAt: at(1) }),
      feedbackItem({ __id: FB2, category: 'rule_error', createdAt: at(2) }),
      reportItem({ __id: FB3, createdAt: at(3) }),
    ]);
    const res = await call('GET', LIST);
    expect(idsOf(bodyOf(res))).toEqual([FB2]);
    // another category answers an empty page without reading anything
    ddb.resetHistory();
    const other = await call('GET', LIST, { query: { category: 'bug' } });
    expect(other.statusCode).toBe(200);
    expect((bodyOf(other) as any).items).toEqual([]);
    expect(indexCalls()).toHaveLength(0);
  });

  it('[FR-212] admin and rules-editor together see every category', async () => {
    setupFeedbackTest(['admin', 'rules-editor']);
    serveFeedback(ddb, [
      profile(),
      feedbackItem({ __id: FB, category: 'idea', createdAt: at(1) }),
      feedbackItem({ __id: FB2, category: 'rule_error', createdAt: at(2) }),
    ]);
    const res = await call('GET', LIST);
    expect((bodyOf(res) as any).items).toHaveLength(2);
  });

  it('[NFR-013] a caller without a staff role, or whose Cognito check fails, gets 404 and nothing is read', async () => {
    serveFeedback(ddb, [profile(), feedbackItem()]);
    const noRole = await call('GET', LIST, { claimGroups: [] });
    expect(noRole.statusCode).toBe(404);
    const stale = await call('GET', LIST, { claimGroups: ['support'] });
    expect(stale.statusCode).toBe(200);
    setupFeedbackTest([]); // token still says support, Cognito says no group any more
    serveFeedback(ddb, [profile(), feedbackItem()]);
    ddb.resetHistory();
    const revoked = await call('GET', LIST, { claimGroups: ['support'] });
    expect(revoked.statusCode).toBe(404);
    expect(indexCalls()).toHaveLength(0);
  });

  it('[FR-212] a bad query is 400 (status, category, limit above 50)', async () => {
    serveFeedback(ddb, [profile()]);
    for (const query of [{ status: 'closed' }, { category: 'praise' }, { limit: '51' }]) {
      expect((await call('GET', LIST, { query })).statusCode).toBe(400);
    }
  });
});
