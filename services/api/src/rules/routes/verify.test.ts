// `POST /v1/admin/rules/versions/{version}/verifications` (009 CL-22, F-03, F-07) [US-069] [FR-203] [FR-170] [FR-194].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- untyped mock bodies */
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { RulesVersionViewSchema } from '@truffe-pet-health/shared/api/rules';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { readCatalog, verificationDates } from '../catalog.ts';
import { setRulesClock } from '../common.ts';
import { handler } from '../handler.ts';
import { TRANSACTION_ATTEMPTS, setTransactSleep } from '../../pets/common.ts';
import {
  NOW,
  SECRET_SUB,
  SUB,
  addVersions,
  contentVerified,
  installDb,
  makeDraft,
  makePublished,
  makePublicCall,
  newDb,
  setupRulesTest,
  teardownRulesTest,
  world,
  type FakeDb,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const publicGet = makePublicCall(handler);
const KEY = 'key-0123456789abcdef';
const PATH = (v: string): string => `/v1/admin/rules/versions/${v}/verifications`;

let db: FakeDb;
let verifyItems: Record<string, any>[];
let profile: Record<string, unknown> | undefined;
let txCount: number;
let beforeTx: ((n: number) => void) | undefined;
let tokens: string[];

const cancelled = (codes: string[]): Error =>
  Object.assign(new Error('cancelled'), {
    name: 'TransactionCanceledException',
    CancellationReasons: codes.map((Code) => ({ Code })),
  });

/** In-memory transaction: conditions of the data model section 3, writes applied only when all pass. */
function installTransaction(): void {
  ddb.on(TransactWriteCommand).callsFake((input: any) => {
    txCount += 1;
    tokens.push(input.ClientRequestToken);
    beforeTx?.(txCount);
    const items: any[] = input.TransactItems;
    const codes = items.map((it) => {
      if (it.Update !== undefined)
        return it.Update.ExpressionAttributeValues[':cv'] === db.catalog!.catalogVersion
          ? 'None'
          : 'ConditionalCheckFailed';
      if (it.Put.Item.SK?.startsWith('VERIFY#'))
        return verifyItems.some((v) => v.SK === it.Put.Item.SK) ? 'ConditionalCheckFailed' : 'None';
      return 'None';
    });
    if (codes.some((c) => c !== 'None')) throw cancelled(codes);
    for (const it of items) {
      if (it.Update !== undefined) {
        const names = it.Update.ExpressionAttributeNames;
        const values = it.Update.ExpressionAttributeValues;
        const cat = db.catalog as any;
        cat.verification = { ...cat.verification, [names['#v']]: values[':overlay'] };
        cat.catalogVersion += 1;
        cat.updatedAt = values[':now'];
      } else if (it.Put.Item.SK?.startsWith('VERIFY#')) verifyItems.push(it.Put.Item);
    }
    return {};
  });
}

function installExtras(): void {
  ddb.on(GetCommand, { Key: { SK: 'PROFILE' } }).callsFake(() => ({ Item: profile }));
  ddb.on(QueryCommand).callsFake((input: any) => {
    const prefix: string = input.ExpressionAttributeValues[':prefix'];
    const rows = verifyItems
      .filter((v) => v.SK.startsWith(prefix))
      .sort((a, b) => b.SK.localeCompare(a.SK));
    return { Items: rows.slice(0, input.Limit ?? rows.length) };
  });
  installTransaction();
}

const post = (
  version: string,
  body: unknown,
  headers: Record<string, string> | undefined = { 'idempotency-key': KEY },
): Promise<ReturnType<typeof asStructured>> =>
  (handler as any)(
    jwtEvent({
      method: 'POST',
      path: PATH(version),
      headers: { 'content-type': 'application/json', ...headers },
      pathParameters: { version },
      body: JSON.stringify(body),
      claims: accessClaims({ 'cognito:groups': `[${world.groups.join(' ')}]` }),
    }),
    lambdaContext(),
  ).then(asStructured);

const content = contentVerified('2026-06-01', { 'RULE-RAB-3': '2026-01-15' });
const one = { ruleCodes: ['RULE-RAB-3'], source: 'EUR-Lex 2026/133' };

beforeEach(() => {
  ddb.reset();
  setupRulesTest(['rules-editor']);
  process.env.AUDIT_TABLE_NAME = 'audit';
  setTransactSleep(() => Promise.resolve());
  db = newDb();
  installDb(ddb, db);
  verifyItems = [];
  profile = undefined;
  txCount = 0;
  beforeTx = undefined;
  tokens = [];
  installExtras();
  addVersions(db, [makePublished('2026.1', '2026-04-22', content)]);
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRulesTest();
});

const txItems = (n = 0): any[] =>
  ddb.commandCalls(TransactWriteCommand)[n]!.args[0].input.TransactItems!;

describe('POST /v1/admin/rules/versions/{version}/verifications', () => {
  it('[FR-203] marks RULE-RAB-3 verified today, stores name and source, creates no new VER#', async () => {
    profile = { displayName: 'Thomas Verifier', timeZone: 'Europe/Paris' };
    const res = await post('2026.1', one);
    expect(res.statusCode).toBe(200);
    const view = RulesVersionViewSchema.parse(bodyOf(res));
    expect(view.verification['RULE-RAB-3']).toEqual({
      date: '2026-12-26',
      byName: 'Thomas Verifier',
      source: 'EUR-Lex 2026/133',
      origin: 'reverification',
    });
    // untouched rules keep their content date
    expect(view.verification['RULE-RAB-1']).toMatchObject({
      date: '2026-06-01',
      origin: 'content',
    });
    expect(JSON.stringify(bodyOf(res))).not.toContain(SUB);

    const items = txItems();
    expect(items).toHaveLength(3);
    expect(items[0].Put.Item).toMatchObject({
      PK: 'RULES#eu-internal',
      SK: 'VERIFY#2026.0001#RULE-RAB-3#2026-12-26T09:00:00.000Z',
      entityType: 'RulesVerification',
      versionId: '2026.1',
      ruleCode: 'RULE-RAB-3',
      date: '2026-12-26',
      by: SUB,
      byName: 'Thomas Verifier',
      source: 'EUR-Lex 2026/133',
    });
    expect(items.some((i) => String(i.Put?.Item?.SK ?? '').startsWith('VER#'))).toBe(false);
    expect(db.versions.size).toBe(1);
    expect(items[2].Put.TableName).toBe('audit');
    expect(items[2].Put.Item.action).toBe('rules.verified');
  });

  it('[FR-203] the catalogue update writes one map path, pinned by catalogVersion (F-03)', async () => {
    db.catalog = { ...db.catalog!, verification: {} };
    await post('2026.1', one);
    const upd = txItems()[1].Update;
    expect(upd.UpdateExpression).toBe('SET #ver.#v = :overlay, #cv = #cv + :one, #ua = :now');
    expect(upd.ConditionExpression).toBe('#cv = :cv');
    expect(upd.ExpressionAttributeNames['#v']).toBe('2026.1');
    expect(upd.ExpressionAttributeValues[':cv']).toBe(3);
    expect(Object.keys(upd.ExpressionAttributeValues[':overlay'])).toEqual(['RULE-RAB-3']);
    expect((db.catalog as any).catalogVersion).toBe(4);
  });

  it('[FR-203] merges the overlay of the version as read with the new entries', async () => {
    db.catalog = {
      ...db.catalog!,
      verification: {
        '2026.1': {
          'RULE-ECH-1': { date: '2026-09-01', by: 'x', byName: 'Old', source: 's', at: 'a' },
          'RULE-RAB-3': { date: '2026-02-01', by: 'x', byName: 'Old', source: 's', at: 'a' },
        },
        '2025.1': { 'RULE-NB-1': { date: '2025-05-05' } },
      },
    };
    await post('2026.1', one);
    const overlay = txItems()[1].Update.ExpressionAttributeValues[':overlay'];
    expect(Object.keys(overlay).sort()).toEqual(['RULE-ECH-1', 'RULE-RAB-3']);
    expect(overlay['RULE-ECH-1'].date).toBe('2026-09-01');
    expect(overlay['RULE-RAB-3'].date).toBe('2026-12-26');
  });

  it('[FR-203] three rules: one transaction, one audit entry listing them, one shared verifiedAt', async () => {
    const res = await post('2026.1', {
      ruleCodes: ['RULE-RAB-3', 'RULE-RAB-1', 'RULE-RAB-2'],
      source: 'EUR-Lex 2026/133',
      note: 'checked art. 10',
    });
    expect(res.statusCode).toBe(200);
    const items = txItems();
    expect(items).toHaveLength(5);
    const audit = items[4].Put.Item;
    expect(audit.details.ruleCodes).toBe('RULE-RAB-1,RULE-RAB-2,RULE-RAB-3');
    expect(new Set(items.slice(0, 3).map((i) => i.Put.Item.verifiedAt)).size).toBe(1);
    expect(items[0].Put.Item.note).toBe('checked art. 10');
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
  });

  it('[FR-170] the next rabies evaluation sees the new date', async () => {
    await post('2026.1', one);
    const catalog = await readCatalog({ consistent: true });
    expect(verificationDates(catalog, '2026.1')['RULE-RAB-3']).toBe('2026-12-26');
  });

  it('[FR-203] the editor local day: a New York editor at 21:00 on 26 December', async () => {
    setRulesClock(() => new Date('2026-12-27T02:00:00.000Z'));
    profile = { displayName: 'Thomas', timeZone: 'America/New_York' };
    const res = await post('2026.1', one);
    expect(RulesVersionViewSchema.parse(bodyOf(res)).verification['RULE-RAB-3']?.date).toBe(
      '2026-12-26',
    );
  });

  it('[FR-203] no profile name: "Rules editor"; an invalid zone falls back to Paris', async () => {
    profile = { timeZone: 'Not/AZone' };
    const res = await post('2026.1', one);
    expect(res.statusCode).toBe(200);
    expect(verifyItems[0]).toMatchObject({ byName: 'Rules editor', date: '2026-12-26' });
  });

  it('[FR-203] a client-supplied by / byName is refused (strict body)', async () => {
    const res = await post('2026.1', { ...one, by: 'someone', byName: 'Mallory' });
    expect(res.statusCode).toBe(400);
    expect(txCount).toBe(0);
  });

  it('[FR-203] a draft is refused: 409 RESOURCE_READ_ONLY not_in_force', async () => {
    const d = makeDraft('2027.1');
    db.versions.set(String(d.item.SK), d.item);
    (db.catalog as any).draft = d.pointer;
    const res = await post('2027.1', one);
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'not_in_force' },
    });
    expect(txCount).toBe(0);
  });

  it('[FR-203] a superseded version is refused', async () => {
    addVersions(db, [
      makePublished('2026.1', '2026-04-22', content),
      makePublished('2026.2', '2026-10-01', content),
    ]);
    const res = await post('2026.1', one);
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'not_in_force' } });
    expect(txCount).toBe(0);
  });

  it('[FR-203] a scheduled version is refused; an unknown version is 404', async () => {
    addVersions(db, [
      makePublished('2026.1', '2026-04-22', content),
      makePublished('2027.1', '2027-06-01', content),
    ]);
    expect((await post('2027.1', one)).statusCode).toBe(409);
    expect((await post('2030.9', one)).statusCode).toBe(404);
    expect(txCount).toBe(0);
  });

  it('[NFR-013] support-only and non-staff callers get 404; admin is accepted', async () => {
    world.groups = ['support'];
    expect((await post('2026.1', one)).statusCode).toBe(404);
    world.groups = [];
    expect((await post('2026.1', one)).statusCode).toBe(404);
    world.groups = ['admin'];
    expect((await post('2026.1', one)).statusCode).toBe(200);
  });

  it('[FR-203] validation: missing key, empty, 13, duplicate, unknown code, short source', async () => {
    expect((await post('2026.1', one, {})).statusCode).toBe(400);
    const codes = [
      'RULE-RAB-1', 'RULE-RAB-2', 'RULE-RAB-3', 'RULE-ECH-1', 'RULE-NB-1',
      'RULE-NAT-1', 'RULE-NAT-10', 'RULE-NAT-2', 'RULE-NAT-3', 'RULE-NAT-4',
      'RULE-NAT-5', 'RULE-NAT-6', 'RULE-NAT-7',
    ]; // prettier-ignore
    for (const body of [
      { ...one, ruleCodes: [] },
      { ...one, ruleCodes: codes },
      { ...one, ruleCodes: ['RULE-RAB-3', 'RULE-RAB-3'] },
      { ...one, ruleCodes: ['RULE-NOPE'] },
      { ...one, source: 'ab' },
    ]) {
      expect((await post('2026.1', body)).statusCode).toBe(400);
    }
    expect((await post('2026.01', one)).statusCode).toBe(404); // F-20: non-canonical id never resolves
    expect(txCount).toBe(0);
  });

  it('[FR-203] replay with the same key returns the stored view and writes once', async () => {
    const first = await post('2026.1', one);
    const second = await post('2026.1', one);
    expect(second.statusCode).toBe(200);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(first.headers['idempotent-replay']).toBeUndefined();
    expect(bodyOf(second)).toEqual(bodyOf(first));
    expect(txCount).toBe(1);
    expect(verifyItems).toHaveLength(1);
  });

  it('[FR-203] a different key writes a second time', async () => {
    await post('2026.1', one);
    setRulesClock(() => new Date(NOW.getTime() + 60_000));
    await post('2026.1', one, { 'idempotency-key': 'other-key-0123456789' });
    expect(verifyItems).toHaveLength(2);
  });

  it('[FR-203] stale catalogue: re-read, rebuild with the concurrent entry, new token', async () => {
    beforeTx = (n) => {
      if (n === 1) {
        (db.catalog as any).catalogVersion += 1;
        (db.catalog as any).verification = {
          '2026.1': { 'RULE-ECH-1': { date: '2026-12-01', byName: 'Other' } },
        };
      }
    };
    const res = await post('2026.1', one);
    expect(res.statusCode).toBe(200);
    expect(txCount).toBe(2);
    expect(tokens[0]).not.toBe(tokens[1]);
    const overlay = txItems(1)[1].Update.ExpressionAttributeValues[':overlay'];
    expect(Object.keys(overlay).sort()).toEqual(['RULE-ECH-1', 'RULE-RAB-3']);
    expect(txItems(1)[1].Update.ExpressionAttributeValues[':cv']).toBe(4);
  });

  it('[FR-203] two identical concurrent requests write once (replay found on the retry path)', async () => {
    beforeTx = (n) => {
      if (n === 1) {
        // the winner of the race: same requestId, written between our read and our write
        const winner = {
          PK: 'RULES#eu-internal',
          SK: 'VERIFY#2026.0001#RULE-RAB-3#2026-12-26T08:59:59.000Z',
          requestId: undefined as unknown,
        };
        verifyItems.push(winner);
        (db.catalog as any).catalogVersion += 1;
        (db.catalog as any).verification = {
          '2026.1': { 'RULE-RAB-3': { date: '2026-12-26', byName: 'Thomas' } },
        };
        // requestId = sha256(sub + key)
        winner.requestId = requestIdOf(SUB, KEY);
      }
    };
    const res = await post('2026.1', one);
    expect(res.statusCode).toBe(200);
    expect(res.headers['idempotent-replay']).toBe('true');
    expect(txCount).toBe(1);
    expect(verifyItems).toHaveLength(1);
  });

  it('[FR-203] the token is a digest of the built request (<= 36 chars), not of the key', async () => {
    await post('2026.1', one);
    expect(tokens[0]).toMatch(/^[0-9a-f]{36}$/);
    // same key, later instant, nothing stored (a new request): another token
    verifyItems = [];
    db.catalog = { ...db.catalog!, catalogVersion: 3, verification: {} };
    setRulesClock(() => new Date(NOW.getTime() + 3_600_000));
    await post('2026.1', one);
    expect(tokens[1]).toMatch(/^[0-9a-f]{36}$/);
    expect(tokens[1]).not.toBe(tokens[0]);
  });

  it('[FR-203] a transient conflict resends the same request (same token) and succeeds', async () => {
    let failed = false;
    beforeTx = (n) => {
      if (n === 1 && !failed) {
        failed = true;
        throw cancelled(['None', 'TransactionConflict', 'None']);
      }
    };
    const res = await post('2026.1', one);
    expect(res.statusCode).toBe(200);
    expect(txCount).toBe(2);
    expect(tokens[0]).toBe(tokens[1]);
  });

  it('[FR-203] conflicts that persist: 503 with Retry-After after the shared attempt limit (CR-04)', async () => {
    beforeTx = () => {
      throw cancelled(['None', 'TransactionConflict', 'None']);
    };
    const res = await post('2026.1', one);
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBeDefined();
    expect(txCount).toBe(TRANSACTION_ATTEMPTS);
  });

  it('[FR-203] a catalogue that keeps moving: 503 after 3 retries', async () => {
    beforeTx = () => {
      (db.catalog as any).catalogVersion += 1;
    };
    const res = await post('2026.1', one);
    expect(res.statusCode).toBe(503);
    expect(txCount).toBe(4);
    expect(verifyItems).toHaveLength(0);
  });

  it('[FR-203] an unusable stored content: 503 and nothing written', async () => {
    addVersions(db, [makePublished('2026.1', '2026-04-22', content, { sha: 'f'.repeat(64) })]);
    const res = await post('2026.1', one);
    expect(res.statusCode).toBe(503);
    expect(txCount).toBe(0);
  });

  it('[NFR-011] over 60 writes per hour per account: 429', async () => {
    const { UpdateCommand } = await import('@aws-sdk/lib-dynamodb');
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 61 } });
    expect((await post('2026.1', one)).statusCode).toBe(429);
    expect(txCount).toBe(0);
  });

  it('[NFR-021] the public page never shows the editor name or sub after a verification', async () => {
    profile = { displayName: 'Thomas Verifier' };
    await post('2026.1', one);
    const res = await publicGet('/v1/public/rules');
    expect(res.statusCode).toBe(200);
    const text = JSON.stringify(bodyOf(res));
    for (const secret of ['Thomas Verifier', SUB, SECRET_SUB, 'EUR-Lex 2026/133']) {
      expect(text).not.toContain(secret);
    }
  });
});

import { createHash } from 'node:crypto';
const requestIdOf = (sub: string, key: string): string =>
  createHash('sha256').update(`${sub}${key}`).digest('hex');
