// Tests of GET /v1/admin/audit [US-066] [US-065] [FR-194] [NFR-014] (CL-21).
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCursorKeyCache } from '../platform/cursor.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import {
  CALLER,
  asStructured,
  auditPuts,
  bodyOf,
  freshWorld,
  installWorld,
  lambdaContext,
  staffEvent,
  type World,
} from './fixtures.test-helpers.ts';
import { getAuditLog } from './audit-log.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);
const ssm = mockClient(SSMClient);
interface AuditResponse {
  code?: string;
  items: { at: string }[];
  nextCursor?: string;
}
const handler = withPlatform(getAuditLog);
let world: World;

const get = async (query: Record<string, string> = {}, groups = '[admin]') => {
  const res = asStructured(
    await handler(
      staffEvent({ method: 'GET', path: '/v1/admin/audit', query, groups }),
      lambdaContext(),
    ),
  );
  return { status: res.statusCode, body: bodyOf(res) as AuditResponse };
};

const entry = (n: number, day = '2026-12-20') => ({
  PK: `AUDIT#${day}#0`,
  SK: `${day}T10:00:0${n}.000Z#ID${n}`,
  createdAt: `${day}T10:00:0${n}.000Z`,
  action: 'support.account.disabled',
  actorId: CALLER,
  actorRoles: ['support'],
  targetType: 'user',
  targetId: 'abc',
  reason: 'why',
  correlationId: 'corr-1',
  expiresAt: 1,
  entityType: 'AuditEntry',
});
const queries = () => ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  ssm.reset();
  world = freshWorld();
  world.callerGroups = ['admin'];
  installWorld(ddb, cognito, world);
  process.env.APP_ENV = 'dev';
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: 'a-very-secret-cursor-key' } });
  resetCursorKeyCache();
  ddb.on(QueryCommand).resolves({ Items: [] });
});

describe('GET /v1/admin/audit', () => {
  it('[FR-194] [US-066] reads day partitions newest first and maps entries to the view', async () => {
    ddb.on(QueryCommand).resolves({ Items: [entry(2), entry(1)] });
    const r = await get({ from: '2026-12-20', to: '2026-12-20' });
    expect(r.status).toBe(200);
    expect(r.body.items[0]).toEqual({
      at: '2026-12-20T10:00:02.000Z',
      action: 'support.account.disabled',
      actorId: CALLER,
      actorRoles: ['support'],
      targetType: 'user',
      targetId: 'abc',
      reason: 'why',
      correlationId: 'corr-1',
    });
    const [q] = queries();
    expect(q).toMatchObject({ TableName: 'audit', ScanIndexForward: false, Limit: 50 });
    expect(q!.IndexName).toBeUndefined();
    expect(q!.ExpressionAttributeValues).toEqual({ ':pk': 'AUDIT#2026-12-20#0' });
    expect(r.body.nextCursor).toBeUndefined();
  });

  it('[FR-194] defaults to the last 7 days (7 partitions, newest first)', async () => {
    await get();
    const pks = queries().map((q) => q.ExpressionAttributeValues![':pk'] as string);
    expect(pks).toHaveLength(7);
    expect([...pks].sort().reverse()).toEqual(pks);
    expect(pks[0]).toBe(`AUDIT#${new Date().toISOString().slice(0, 10)}#0`);
  });

  it('[FR-194] actor reads GSI1, target reads GSI2, with the range as sort key bounds', async () => {
    await get({ actor: CALLER, from: '2026-12-01', to: '2026-12-10' });
    await get({ target: 'user:abc', from: '2026-12-01', to: '2026-12-10' });
    const [actor, target] = queries();
    expect(actor).toMatchObject({ IndexName: 'GSI1' });
    expect(actor!.ExpressionAttributeValues).toMatchObject({
      ':pk': `ACTOR#${CALLER}`,
      ':lo': '2026-12-01',
    });
    expect(target).toMatchObject({ IndexName: 'GSI2' });
    expect(target!.ExpressionAttributeValues).toMatchObject({ ':pk': 'TARGET#user#abc' });
  });

  it('[FR-194] the action filter is a FilterExpression', async () => {
    await get({ action: 'admin.role.granted', from: '2026-12-20', to: '2026-12-20' });
    const [q] = queries();
    expect(q!.FilterExpression).toBe('#action = :action');
    expect(q!.ExpressionAttributeValues).toMatchObject({ ':action': 'admin.role.granted' });
  });

  it('[FR-194] rejects a range over 31 days and an inverted one (400)', async () => {
    expect((await get({ from: '2026-10-01', to: '2026-12-01' })).status).toBe(400);
    expect((await get({ from: '2026-12-10', to: '2026-12-01' })).status).toBe(400);
    expect((await get({ limit: '101' })).status).toBe(400);
    expect((await get({ from: '2026-10-01' })).status).toBe(400);
    expect(queries()).toHaveLength(0);
  });

  it('[FR-194] pages with a signed cursor and continues from the LastEvaluatedKey', async () => {
    const last = { PK: 'AUDIT#2026-12-20#0', SK: entry(1).SK };
    ddb.on(QueryCommand).resolvesOnce({ Items: [entry(2), entry(1)], LastEvaluatedKey: last });
    const first = await get({ from: '2026-12-20', to: '2026-12-20', limit: '2' });
    expect(first.body.nextCursor).toMatch(/^[\w-]+\.[\w-]+$/);
    ddb.on(QueryCommand).resolves({ Items: [entry(0)] });
    const second = await get({
      from: '2026-12-20',
      to: '2026-12-20',
      limit: '2',
      cursor: first.body.nextCursor!,
    });
    expect(second.body.items).toHaveLength(1);
    expect(queries().at(-1)!.ExclusiveStartKey).toEqual(last);
  });

  it('[FR-194] moves to the previous day when a day is exhausted, and cursors resume at the next day', async () => {
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [entry(1, '2026-12-21')] })
      .resolvesOnce({ Items: [entry(2, '2026-12-20')] });
    const r = await get({ from: '2026-12-20', to: '2026-12-21', limit: '2' });
    expect(r.body.items).toHaveLength(2);
    expect(r.body.nextCursor).toBeUndefined();

    ddb.reset();
    installWorld(ddb, cognito, world);
    ddb.on(QueryCommand).resolves({ Items: [entry(1, '2026-12-21')] });
    const page = await get({ from: '2026-12-20', to: '2026-12-21', limit: '1' });
    expect(page.body.nextCursor).toBeDefined();
    ddb.on(QueryCommand).resolves({ Items: [entry(2, '2026-12-20')] });
    const next = await get({
      from: '2026-12-20',
      to: '2026-12-21',
      limit: '1',
      cursor: page.body.nextCursor!,
    });
    expect(next.body.items[0]!.at).toContain('2026-12-20');
    expect(queries().at(-1)!.ExpressionAttributeValues).toEqual({ ':pk': 'AUDIT#2026-12-20#0' });
    expect(queries().at(-1)!.ExclusiveStartKey).toBeUndefined();
  });

  it('[NFR-010] 400 INVALID_CURSOR for a forged cursor or one reused with other filters', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [entry(1)],
      LastEvaluatedKey: { PK: 'AUDIT#2026-12-20#0', SK: entry(1).SK },
    });
    const first = await get({ from: '2026-12-20', to: '2026-12-20', limit: '1' });
    const cursor = first.body.nextCursor!;
    expect(
      (await get({ from: '2026-12-20', to: '2026-12-20', limit: '1', cursor: `x${cursor}` })).body,
    ).toMatchObject({ code: 'INVALID_CURSOR' });
    const other = await get({
      from: '2026-12-20',
      to: '2026-12-20',
      limit: '1',
      action: 'a',
      cursor,
    });
    expect(other).toMatchObject({ status: 400, body: { code: 'INVALID_CURSOR' } });
  });

  it('[FR-194] viewing is audited with the filter names only', async () => {
    await get({ actor: CALLER, from: '2026-12-01', to: '2026-12-02' });
    expect(auditPuts(ddb)).toHaveLength(1);
    expect(auditPuts(ddb)[0]).toMatchObject({
      action: 'admin.audit.viewed',
      actorRoles: ['admin'],
      details: { filters: 'from,to,actor,limit' },
    });
    expect(JSON.stringify(auditPuts(ddb)[0]!.details)).not.toContain(CALLER);
  });

  it('[FR-194] [FR-190] support-only callers get 404 and nothing is read', async () => {
    world.callerGroups = ['support'];
    expect((await get({}, '[support]')).status).toBe(404);
    expect(queries()).toHaveLength(0);
  });
});
