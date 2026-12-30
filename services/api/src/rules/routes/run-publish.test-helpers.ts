// Fixtures of the run and publication route tests (not a test file): a request helper with a body, and a fake
// `TransactWriteItems` that applies the 4 rules transaction shapes to the in-memory table (conditions evaluated for real
// on the attributes they name), so a run followed by a publication is exercised end to end.
import { TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { canceled } from '../../imports/routes/test-helpers.ts';
import {
  accessClaims,
  asStructured,
  jwtEvent,
  lambdaContext,
} from '../../platform/middleware/fixtures.test-helpers.ts';
import { world, type FakeDb } from './test-helpers.ts';

type Handler = (event: never, context: never) => Promise<unknown>;

export const callWithBody =
  (handler: Handler) =>
  (
    method: string,
    path: string,
    opts: { body?: unknown; headers?: Record<string, string>; claimGroups?: string[] } = {},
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

type Item = Record<string, unknown>;
interface TxItem {
  Put?: { TableName: string; Item: Item; ConditionExpression?: string };
  Update?: {
    TableName: string;
    Key: { PK: string; SK: string };
    UpdateExpression: string;
    ConditionExpression?: string;
    ExpressionAttributeNames?: Record<string, string>;
    ExpressionAttributeValues: Record<string, unknown>;
  };
}

export interface TxWorld {
  runs: Item[];
  audits: Item[];
  /** Transactions received, in order (applied or refused). */
  commands: { token: string | undefined; items: TxItem[] }[];
  /** Errors (or functions returning the error, run when the call happens) thrown by the next transactions, one per call. */
  failures: unknown[];
}

export const newTxWorld = (): TxWorld => ({ runs: [], audits: [], commands: [], failures: [] });

const asRecord = (v: unknown): Item => (typeof v === 'object' && v !== null ? (v as Item) : {});

/** Installs the fake `TransactWriteItems` on `ddb` over `db` and `tx`. */
export function installTransactions(
  ddb: AwsClientStub<DynamoDBDocumentClient>,
  db: FakeDb,
  tx: TxWorld,
): void {
  ddb
    .on(TransactWriteCommand)
    .callsFake((input: { ClientRequestToken?: string; TransactItems: TxItem[] }) => {
      tx.commands.push({ token: input.ClientRequestToken, items: input.TransactItems });
      const failure = tx.failures.shift();
      if (failure !== undefined)
        throw typeof failure === 'function' ? (failure as () => unknown)() : failure;
      const reasons: { code: string; item?: Item }[] = [];
      const effects: (() => void)[] = [];
      for (const it of input.TransactItems) {
        if (it.Put !== undefined) {
          const put = it.Put;
          const isRun = String(put.Item.SK).startsWith('RUN#');
          const exists = isRun && tx.runs.some((r) => r.SK === put.Item.SK && r.PK === put.Item.PK);
          reasons.push(exists ? { code: 'ConditionalCheckFailed' } : { code: 'None' });
          effects.push(() => (isRun ? tx.runs : tx.audits).push(put.Item));
          continue;
        }
        const up = it.Update!;
        const v = up.ExpressionAttributeValues;
        if (up.Key.SK === 'CATALOG') {
          const cat = db.catalog!;
          const draft = asRecord(cat.draft);
          const ok = cat.catalogVersion === v[':cv'] && draft.versionId === v[':id'];
          reasons.push(ok ? { code: 'None' } : { code: 'ConditionalCheckFailed', item: cat });
          effects.push(() => {
            cat.published = [...(cat.published as Item[]), ...(v[':entry'] as Item[])];
            delete cat.draft;
            cat.catalogVersion = (cat.catalogVersion as number) + 1;
            cat.updatedAt = v[':now'];
            const names = up.ExpressionAttributeNames ?? {};
            for (const m of up.UpdateExpression.matchAll(/#ver\.(#o\d+)/g)) {
              delete asRecord(cat.verification)[names[m[1]!]!];
            }
          });
          continue;
        }
        const item = db.versions.get(up.Key.SK);
        const draftOk =
          item?.status === 'draft' &&
          (v[':sha'] === undefined || item.contentSha256 === v[':sha']) &&
          (v[':v'] === undefined || item.version === v[':v']) &&
          (v[':published'] === undefined || asRecord(item.latestRun).runId === v[':runId']);
        reasons.push(
          draftOk
            ? { code: 'None' }
            : { code: 'ConditionalCheckFailed', ...(item ? { item } : {}) },
        );
        effects.push(() => {
          if (v[':run'] !== undefined) item!.latestRun = v[':run'];
          if (v[':published'] !== undefined) {
            item!.status = 'published';
            item!.publishedAt = v[':now'];
            item!.publishedBy = v[':sub'];
            item!.publishedByName = v[':name'];
            item!.publishedRunId = v[':runId'];
            if (v[':just'] !== undefined) item!.justification = v[':just'];
            item!.version = (item!.version as number) + 1;
          }
        });
      }
      if (reasons.some((r) => r.code !== 'None')) throw canceled(reasons);
      for (const apply of effects) apply();
      return {};
    });
}
