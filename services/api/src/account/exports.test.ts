// Tests of the export routes [US-010] [FR-020] [FR-021] [FR-022] [NFR-010] [NFR-011] [NFR-014].
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SUB,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { resetDocClient } from '../platform/ddb.ts';
import {
  getExportById,
  getExportDownload,
  getExports,
  postExport,
  setExportDeps,
} from './exports.ts';

const ddb = mockClient(DynamoDBDocumentClient);
void DynamoDBClient;

const NOW = new Date('2026-12-22T10:00:00.000Z');
const ID = '01JFA2B3C4D5E6F7G8H9J0K1M2';
const OTHER = '01JFA2B3C4D5E6F7G8H9J0K1M3';
const invokeWorker = vi.fn().mockResolvedValue(undefined);
const presignGet = vi.fn().mockResolvedValue('https://s3.example.org/signed');

const readyItem = (over: Record<string, unknown> = {}) => ({
  PK: `USER#${SUB}`,
  SK: `EXPORT#${ID}`,
  entityType: 'DataExport',
  status: 'ready',
  requestedAt: '2026-12-22T09:00:00.000Z',
  readyAt: '2026-12-22T09:05:00.000Z',
  availableUntil: '2026-12-29T09:05:00.000Z',
  s3Key: `exports/${SUB}/${ID}.zip`,
  sizeBytes: 100,
  version: 3,
  ...over,
});

const call = (
  handler: ReturnType<typeof withPlatform>,
  options: Parameters<typeof jwtEvent>[0] = {},
) => handler(jwtEvent(options), lambdaContext());
const post = withPlatform(postExport);
const list = withPlatform(getExports);
const one = withPlatform(getExportById);
const download = withPlatform(getExportDownload);
const withId = (id: string, suffix = '') => ({
  method: 'GET',
  path: `/v1/me/exports/${id}${suffix}`,
  pathParameters: { exportId: id },
});
const conditionFailed = (item?: Record<string, unknown>) =>
  Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException', Item: item });
const auditPuts = () =>
  ddb
    .commandCalls(PutCommand)
    .map((c) => c.args[0].input)
    .filter((i) => i.TableName === 'audit');

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  clearSessionCache();
  invokeWorker.mockClear().mockResolvedValue(undefined);
  presignGet.mockClear();
  setExportDeps({ now: () => NOW, newId: () => ID, invokeWorker, presignGet });
  setDefaultProfileReader(() =>
    Promise.resolve({ status: 'active', tokensValidAfter: '1970-01-01T00:00:00.000Z' }),
  );
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.AUDIT_TABLE_NAME = 'audit';
  ddb.on(PutCommand).resolves({});
  ddb.on(UpdateCommand).resolves({});
  ddb.on(DeleteCommand).resolves({});
});

describe('POST /v1/me/exports', () => {
  it('[FR-022] [US-010] gates, stores the pending export, invokes the worker async, audits, answers 202', async () => {
    const res = asStructured(await call(post, { method: 'POST', path: '/v1/me/exports' }));
    expect(res.statusCode).toBe(202);
    expect(bodyOf(res)).toEqual({
      exportId: ID,
      status: 'pending',
      requestedAt: NOW.toISOString(),
    });
    const puts = ddb.commandCalls(PutCommand).map((c) => c.args[0].input);
    const gate = puts.find((p) => p.Item?.SK === 'EXPORTGATE')!;
    expect(gate.ConditionExpression).toContain('attribute_not_exists(PK)');
    expect(gate.Item?.expiresAt).toBe(Math.floor(NOW.getTime() / 1000) + 90_000);
    const job = puts.find((p) => p.Item?.SK === `EXPORT#${ID}`)!;
    expect(job.Item).toMatchObject({ PK: `USER#${SUB}`, status: 'pending', availableUntil: null });
    expect(job.Item).toMatchObject({
      GSI2PK: 'EXPORTPENDING',
      GSI2SK: `${NOW.toISOString()}#${ID}`,
    });
    expect(job.Item?.expiresAt).toBe(Math.floor(NOW.getTime() / 1000) + 8 * 86_400);
    expect(invokeWorker).toHaveBeenCalledWith({ sub: SUB, exportId: ID });
    expect(auditPuts()[0]!.Item).toMatchObject({
      action: 'account.export.requested',
      targetId: ID,
    });
  });

  it('[FR-022] a second request within 24 h gets 429 with retry-after and details.retryAt', async () => {
    ddb
      .on(PutCommand)
      .rejects(conditionFailed({ lastRequestedAt: { S: '2026-12-22T04:00:00.000Z' } }));
    const res = asStructured(await call(post, { method: 'POST', path: '/v1/me/exports' }));
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe(String(18 * 3600));
    expect(bodyOf(res)).toMatchObject({
      code: 'RATE_LIMITED',
      details: { retryAfter: 18 * 3600, retryAt: '2026-12-23T04:00:00.000Z' },
    });
    expect(invokeWorker).not.toHaveBeenCalled();
  });

  it.each([
    ['missing Item', undefined],
    ['unparseable value', { lastRequestedAt: { S: 'not-a-date' } }],
    ['non-string wire value', { lastRequestedAt: { N: '12' } }],
  ])('[FR-022] still answers 429 (never 500) with %s', async (_n, item) => {
    ddb.on(PutCommand).rejects(conditionFailed(item));
    const res = asStructured(await call(post, { method: 'POST', path: '/v1/me/exports' }));
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe(String(24 * 3600));
  });

  it('[US-010] fails the item and releases the gate when the invoke fails', async () => {
    invokeWorker.mockRejectedValue(new Error('lambda down'));
    const res = asStructured(await call(post, { method: 'POST', path: '/v1/me/exports' }));
    expect(res.statusCode).toBe(500);
    expect(
      ddb.commandCalls(UpdateCommand)[0]!.args[0].input.ExpressionAttributeValues,
    ).toMatchObject({ ':failed': 'failed' });
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.UpdateExpression).toContain(
      'REMOVE #g1, #g2',
    );
    expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input.Key).toEqual({
      PK: `USER#${SUB}`,
      SK: 'EXPORTGATE',
    });
  });

  it('[FR-022] releases the 24 h gate when the export item write fails', async () => {
    ddb.on(PutCommand).callsFake((input: { Item?: { SK?: string } }) => {
      if (input.Item?.SK === `EXPORT#${ID}`) return Promise.reject(new Error('throttled'));
      return Promise.resolve({});
    });
    const res = asStructured(await call(post, { method: 'POST', path: '/v1/me/exports' }));
    expect(res.statusCode).toBe(500);
    expect(invokeWorker).not.toHaveBeenCalled();
    expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input.Key).toEqual({
      PK: `USER#${SUB}`,
      SK: 'EXPORTGATE',
    });
  });

  it('[FR-022] still releases the gate when the compensating item update fails', async () => {
    invokeWorker.mockRejectedValue(new Error('lambda down'));
    ddb.on(UpdateCommand).rejects(new Error('ddb down'));
    const res = asStructured(await call(post, { method: 'POST', path: '/v1/me/exports' }));
    expect(res.statusCode).toBe(500);
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
  });

  it('[NFR-010] 401 without a JWT context', async () => {
    const event = jwtEvent({ method: 'POST', path: '/v1/me/exports' });
    delete (event.requestContext as { authorizer?: unknown }).authorizer;
    expect(asStructured(await post(event, lambdaContext())).statusCode).toBe(401);
  });

  it('[FR-021] works in limited mode (pending acceptances)', async () => {
    setDefaultProfileReader(() =>
      Promise.resolve({
        status: 'active',
        tokensValidAfter: '1970-01-01T00:00:00.000Z',
        consents: { terms: { seq: 0 } },
      }),
    );
    expect(
      asStructured(await call(post, { method: 'POST', path: '/v1/me/exports' })).statusCode,
    ).toBe(202);
  });
});

describe('GET /v1/me/exports', () => {
  it('[FR-021] lists at most 7 newest first, hiding expired items, under the caller partition', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [
        readyItem({ SK: `EXPORT#${OTHER}`, expiresAt: Math.floor(NOW.getTime() / 1000) - 10 }),
        readyItem(),
        {
          PK: `USER#${SUB}`,
          SK: 'EXPORT#01JFA2B3C4D5E6F7G8H9J0K1M1',
          status: 'pending',
          requestedAt: '2026-12-21T09:00:00.000Z',
          availableUntil: null,
        },
      ],
    });
    const res = asStructured(await call(list, { path: '/v1/me/exports' }));
    expect(res.statusCode).toBe(200);
    const input = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(input).toMatchObject({ ScanIndexForward: false, Limit: 7 });
    expect(input.ExpressionAttributeValues).toMatchObject({
      ':pk': `USER#${SUB}`,
      ':p': 'EXPORT#',
    });
    const items = (bodyOf(res) as { items: Record<string, unknown>[] }).items;
    expect(items.map((i) => i.exportId)).toEqual([ID, '01JFA2B3C4D5E6F7G8H9J0K1M1']);
    expect(items[0]).toEqual({
      exportId: ID,
      status: 'ready',
      requestedAt: '2026-12-22T09:00:00.000Z',
      readyAt: '2026-12-22T09:05:00.000Z',
      availableUntil: '2026-12-29T09:05:00.000Z',
      sizeBytes: 100,
    });
    expect(items[1]).not.toHaveProperty('availableUntil');
  });
});

describe('GET /v1/me/exports/{exportId}', () => {
  it('[FR-021] returns the caller export', async () => {
    ddb.on(GetCommand).resolves({ Item: readyItem() });
    const res = asStructured(await call(one, withId(ID)));
    expect(res.statusCode).toBe(200);
    expect(ddb.commandCalls(GetCommand)[0]!.args[0].input.Key).toEqual({
      PK: `USER#${SUB}`,
      SK: `EXPORT#${ID}`,
    });
  });

  it('[NFR-011] a foreign or unknown id is 404 (key under the caller partition)', async () => {
    ddb.on(GetCommand).resolves({});
    expect(asStructured(await call(one, withId(OTHER))).statusCode).toBe(404);
  });

  it('[NFR-009] a malformed id is 400', async () => {
    expect(asStructured(await call(one, withId('nope'))).statusCode).toBe(400);
  });
});

describe('GET /v1/me/exports/{exportId}/download', () => {
  it('[FR-021] presigns 5 min with the attachment name, clears exportReady, audits', async () => {
    ddb.on(GetCommand).resolves({ Item: readyItem() });
    const res = asStructured(await call(download, withId(ID, '/download')));
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(bodyOf(res)).toEqual({
      url: 'https://s3.example.org/signed',
      expiresAt: '2026-12-22T10:05:00.000Z',
    });
    expect(presignGet).toHaveBeenCalledWith({
      bucket: 'exports',
      key: `exports/${SUB}/${ID}.zip`,
      filename: 'truffe-export-2026-12-22.zip',
      expiresInSeconds: 300,
    });
    const clear = ddb
      .commandCalls(UpdateCommand)
      .map((c) => c.args[0].input)
      .find((i) => i.UpdateExpression === 'REMOVE exportReady')!;
    expect(clear.Key).toEqual({ PK: `USER#${SUB}`, SK: 'PROFILE' });
    expect(auditPuts()[0]!.Item).toMatchObject({
      action: 'account.export.downloaded',
      targetId: ID,
    });
  });

  it('[NFR-011] an s3Key outside exports/<sub>/ is 404 and nothing is presigned', async () => {
    ddb.on(GetCommand).resolves({ Item: readyItem({ s3Key: `exports/${OTHER}/${ID}.zip` }) });
    const res = asStructured(await call(download, withId(ID, '/download')));
    expect(res.statusCode).toBe(404);
    expect(presignGet).not.toHaveBeenCalled();
  });

  it('[FR-021] 409 EXPORT_NOT_READY while pending', async () => {
    ddb
      .on(GetCommand)
      .resolves({ Item: readyItem({ status: 'pending', availableUntil: null, s3Key: undefined }) });
    const res = asStructured(await call(download, withId(ID, '/download')));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ code: 'EXPORT_NOT_READY' });
    expect(presignGet).not.toHaveBeenCalled();
  });

  it('[FR-021] 410 EXPORT_EXPIRED for an 8-day-old export', async () => {
    ddb.on(GetCommand).resolves({
      Item: readyItem({
        readyAt: '2026-12-14T09:00:00.000Z',
        availableUntil: '2026-12-21T09:00:00.000Z',
      }),
    });
    const res = asStructured(await call(download, withId(ID, '/download')));
    expect(res.statusCode).toBe(410);
    expect(bodyOf(res)).toMatchObject({ code: 'EXPORT_EXPIRED' });
  });

  it('[NFR-011] a foreign id is 404 and nothing is presigned', async () => {
    ddb.on(GetCommand).resolves({});
    expect(asStructured(await call(download, withId(OTHER, '/download'))).statusCode).toBe(404);
    expect(presignGet).not.toHaveBeenCalled();
  });

  it('[FR-021] keeps going when exportReady already points to another export', async () => {
    ddb.on(GetCommand).resolves({ Item: readyItem() });
    ddb.on(UpdateCommand).callsFake((input: { UpdateExpression: string }) => {
      if (input.UpdateExpression === 'REMOVE exportReady') throw conditionFailed();
      return {};
    });
    expect(asStructured(await call(download, withId(ID, '/download'))).statusCode).toBe(200);
  });
});
