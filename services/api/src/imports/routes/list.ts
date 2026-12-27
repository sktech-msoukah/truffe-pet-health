// `GET /v1/imports` (007-A, CL-04, CL-26, CL-27, CL-29) [FR-126] [FR-134] [NFR-010]: the caller's imports, newest first,
// with the deletion date. GSI1 `USER#<sub>` / `IMPORT#`, signed cursor bound to the caller; expired items and `discarded`
// tombstones are hidden; a stale in-flight import reads `failed: processing_timeout` (derived, no write).
import { BatchGetCommand } from '@aws-sdk/lib-dynamodb';
import {
  ListImportsQuerySchema,
  type ImportPage,
  type ListImportsQuery,
} from '@truffe-pet-health/shared/api/imports';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { decodeCursor, encodeCursor } from '../../platform/cursor.ts';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';
import { json } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { readOwnerContext } from '../../platform/owner-context.ts';
import { listImports } from '../repository.ts';
import { importsNow } from './common.ts';
import { buildListItem } from './view.ts';

const fingerprint = (sub: string): string => `imports:list:${sub}`;

/** Names of the target pets (<= 50 ids, one `BatchGetItem` per 100). A foreign or deleting pet gives no name. */
async function petNames(sub: string, petIds: readonly string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const unique = [...new Set(petIds)];
  if (unique.length === 0) return names;
  const table = mainTableName();
  let pending: { PK: string; SK: string }[] = unique.map((id) => keys.pet(id));
  for (let attempt = 0; pending.length > 0 && attempt < 3; attempt += 1) {
    const out = await getDocClient().send(
      new BatchGetCommand({
        RequestItems: {
          [table]: {
            Keys: pending,
            ConsistentRead: false,
            ProjectionExpression: 'PK, #name, #ownerId, #status',
            ExpressionAttributeNames: {
              '#name': 'name',
              '#ownerId': 'ownerId',
              '#status': 'status',
            },
          },
        },
      }),
    );
    for (const item of out.Responses?.[table] ?? []) {
      if (item.ownerId !== sub || item.status === 'deleting') continue;
      if (typeof item.name === 'string') {
        names.set(String(item.PK).replace(/^PET#/, ''), item.name.slice(0, 60));
      }
    }
    pending =
      (out.UnprocessedKeys?.[table]?.Keys as { PK: string; SK: string }[] | undefined) ?? [];
  }
  return names;
}

export async function listMyImports(sub: string, query: ListImportsQuery): Promise<ImportPage> {
  const now = importsNow();
  const q = fingerprint(sub);
  const startKey =
    query.cursor === undefined
      ? undefined
      : await decodeCursor(query.cursor, { q, partitionKey: `USER#${sub}` });
  const [page, owner] = await Promise.all([
    listImports(sub, { limit: query.limit, startKey, now }),
    readOwnerContext(sub),
  ]);
  const metas = page.items.filter((m) => m.status !== 'discarded');
  const petIds = metas.flatMap((m) => {
    const target = m.target as { kind?: string; petId?: string } | undefined;
    return target?.kind === 'pet' && typeof target.petId === 'string' ? [target.petId] : [];
  });
  const names = await petNames(sub, petIds);
  const items = metas.map((m) => {
    const target = m.target as { kind?: string; petId?: string } | undefined;
    const petName = target?.petId === undefined ? undefined : names.get(target.petId);
    return buildListItem(m, now, owner.timeZone, petName);
  });
  return {
    items,
    ...(page.lastKey !== undefined && { nextCursor: await encodeCursor({ q, k: page.lastKey }) }),
  };
}

export const getImports = route<undefined, ListImportsQuery>(
  { schemas: { query: ListImportsQuerySchema } },
  async ({ auth, query, correlationId }) => {
    const page = await listMyImports(auth.sub, query);
    return json(200, page, { correlationId });
  },
);
