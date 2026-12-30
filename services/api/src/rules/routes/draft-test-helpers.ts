/* eslint-disable @typescript-eslint/no-unsafe-assignment -- untyped transaction items of the mocked client */
// Fixtures of the draft route tests (not a test file): a request helper with a JSON body, the editor PROFILE, and an
// in-memory simulation of the three draft transactions (conditions and effects of data-model 009 section 3) behind the mocked
// DocumentClient, with scripted failures and a record of every request sent.
import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient, TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import {
  accessClaims,
  asStructured,
  jwtEvent,
  lambdaContext,
} from '../../platform/middleware/fixtures.test-helpers.ts';
import { SUB, canceled } from '../../imports/routes/test-helpers.ts';
import type { FakeDb } from '../test-helpers.ts';
import { world } from './test-helpers.ts';

type Handler = (event: never, context: never) => Promise<unknown>;

export interface BodyCallOptions {
  body?: unknown;
  headers?: Record<string, string>;
  claimGroups?: string[];
}

/** A signed-in staff call with an optional JSON body (the groups of `world`). */
export const makeBodyCall =
  (handler: Handler) =>
  (
    method: string,
    path: string,
    opts: BodyCallOptions = {},
  ): Promise<ReturnType<typeof asStructured>> =>
    handler(
      jwtEvent({
        method,
        path,
        headers: opts.headers ?? {},
        claims: accessClaims({
          'cognito:groups': `[${(opts.claimGroups ?? world.groups).join(' ')}]`,
        }),
        ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
      }) as never,
      lambdaContext() as never,
    ).then(asStructured);

/** The caller's PROFILE with a display name. */
export const installEditorProfile = (
  ddb: AwsClientStub<DynamoDBDocumentClient>,
  displayName: string | null = 'Thomas',
): void => {
  ddb
    .on(GetCommand, { Key: { PK: `USER#${SUB}`, SK: 'PROFILE' } })
    .resolves({ Item: displayName === null ? {} : { displayName } });
};

type Item = Record<string, unknown>;
type TransactItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

export interface Tx {
  /** Every request received (including the failed ones). */
  sent: TransactWriteCommandInput[];
  /** Audit items committed. */
  audits: Item[];
  /** The next send throws `error` after running `effect` (another writer's change, for instance). */
  failNext: (error: Error, effect?: () => void) => void;
  /** Every following send fails (until the end of the test). */
  failAlways: (error: () => Error, effect?: () => void) => void;
}

const sameVersion = (item: Item | undefined, v: Record<string, unknown>): boolean =>
  item?.status === 'draft' && item.version === v[':v'];

/**
 * Evaluates the conditions of the draft transactions against `db` and applies the effects when every one holds (all or
 * nothing). Failure reasons carry the old item (`ALL_OLD`).
 */
export function installTransactions(ddb: AwsClientStub<DynamoDBDocumentClient>, db: FakeDb): Tx {
  const tx: Tx = { sent: [], audits: [], failNext: () => undefined, failAlways: () => undefined };
  const queue: { error: () => Error; effect: (() => void) | undefined }[] = [];
  let always: { error: () => Error; effect: (() => void) | undefined } | undefined;
  tx.failNext = (error, effect) => queue.push({ error: () => error, effect });
  tx.failAlways = (error, effect) => {
    always = { error, effect };
  };

  const check = (it: TransactItem): { ok: boolean; old?: Item } => {
    if (it.Put !== undefined) {
      const item = it.Put.Item as Item;
      if (it.Put.TableName === 'audit') return { ok: true };
      if (item.SK === 'CATALOG') {
        return db.catalog === undefined ? { ok: true } : { ok: false, old: db.catalog };
      }
      const old = db.versions.get(String(item.SK));
      return old === undefined ? { ok: true } : { ok: false, old };
    }
    if (it.Update !== undefined) {
      const key = it.Update.Key as Item;
      const v = it.Update.ExpressionAttributeValues ?? {};
      if (key.SK === 'CATALOG') {
        const c = db.catalog;
        if (c === undefined) return { ok: false };
        const draft = c.draft as Item | null | undefined;
        const cv = c.catalogVersion === v[':cv'];
        const ok = it.Update.UpdateExpression?.includes('list_append')
          ? cv && (draft === undefined || draft === null)
          : cv && draft?.versionId === v[':id'];
        return { ok, old: c };
      }
      const old = db.versions.get(String(key.SK));
      return { ok: sameVersion(old, v), ...(old !== undefined && { old }) };
    }
    if (it.Delete !== undefined) {
      const old = db.versions.get(String((it.Delete.Key as Item).SK));
      return {
        ok: sameVersion(old, it.Delete.ExpressionAttributeValues ?? {}),
        ...(old !== undefined && { old }),
      };
    }
    return { ok: true };
  };

  const apply = (it: TransactItem, ts: string): void => {
    if (it.Put !== undefined) {
      const item = structuredClone(it.Put.Item) as Item;
      if (it.Put.TableName === 'audit') tx.audits.push(item);
      else if (item.SK === 'CATALOG') db.catalog = item;
      else
        db.versions.set(String(item.SK), { ...item, contentGz: (it.Put.Item as Item).contentGz });
    } else if (it.Update !== undefined) {
      const key = it.Update.Key as Item;
      const v = it.Update.ExpressionAttributeValues ?? {};
      if (key.SK === 'CATALOG') {
        const c = db.catalog as Item;
        if (it.Update.UpdateExpression?.includes('list_append')) {
          c.draft = v[':draft'];
          c.usedVersions = [...(c.usedVersions as string[]), ...(v[':ids'] as string[])];
        } else {
          delete c.draft;
        }
        c.catalogVersion = (c.catalogVersion as number) + 1;
        c.updatedAt = v[':now'] ?? ts;
      } else {
        const item = db.versions.get(String(key.SK)) as Item;
        Object.assign(item, {
          contentGz: v[':gz'],
          contentSha256: v[':sha'],
          contentBytes: v[':bytes'],
          effectiveFrom: v[':ef'],
          engineMajor: v[':em'],
          updatedAt: v[':now'],
          updatedBy: v[':sub'],
          updatedByName: v[':name'],
          version: (item.version as number) + 1,
        });
        delete item.latestRun;
      }
    } else if (it.Delete !== undefined) {
      db.versions.delete(String((it.Delete.Key as Item).SK));
    }
  };

  ddb.on(TransactWriteCommand).callsFake((input: TransactWriteCommandInput) => {
    tx.sent.push(input);
    const scripted = queue.shift() ?? always;
    if (scripted !== undefined) {
      scripted.effect?.();
      throw scripted.error();
    }
    const items = input.TransactItems ?? [];
    const results = items.map(check);
    if (results.some((r) => !r.ok)) {
      throw canceled(
        results.map((r) =>
          r.ok
            ? { code: 'None' }
            : { code: 'ConditionalCheckFailed', ...(r.old !== undefined && { item: r.old }) },
        ),
      );
    }
    for (const it of items) apply(it, '');
    return {};
  });
  return tx;
}

/** A TransactionCanceledException whose reasons are `codes` (with optional old items). */
export const cancelWith = (...reasons: { code: string; item?: Record<string, unknown> }[]): Error =>
  canceled(reasons);
