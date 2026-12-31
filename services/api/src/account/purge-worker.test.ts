// Tests of the purge worker [US-011] [FR-024] [FR-025] [FR-026] [FR-027] [NFR-020] [NFR-014] (CL-11, CL-15).
// DynamoDB is an in-memory fake with a token-bucket capacity (8 WCU, LSI/GSI copies make an item cost 2.5 WCU) and a
// simulated clock, so the large-fixture case covers >= 3 minutes of throttled work across continuation tokens (F-07).
import {
  AdminDeleteUserCommand,
  AdminUserGlobalSignOutCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DeleteObjectsCommand, ListObjectVersionsCommand, S3Client } from '@aws-sdk/client-s3';
import {
  BatchWriteCommand,
  DeleteCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cognitoClient } from '../identity/cognito.ts';
import { getDocClient } from '../platform/ddb.ts';

const h = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock('../platform/audit.ts', () => ({ writeAudit: h.audit }));
vi.mock('../platform/secrets.ts', () => ({
  deletionEvidenceHmac: () => Promise.resolve('a'.repeat(64)),
}));

import { buildEvidenceItem } from './evidence.ts';
import { PURGE_UNITS } from './registry.ts';
import { PurgeEventSchema, handler, purgeUnit, type PurgeDeps } from './purge-worker.ts';

const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const DELETION_ID = '01JFA2B3C4D5E6F7G8H9J0K1L2';
const ddb = mockClient(getDocClient());
const cognito = mockClient(cognitoClient);
const s3Client = new S3Client({});
const s3 = mockClient(s3Client);

type Item = Record<string, unknown> & { PK: string; SK: string };

// ---------------------------------------------------------------------------
// Fake table
// ---------------------------------------------------------------------------
let store: Map<string, Item>;
let log: string[];
let clock: number;
let tokens: number;
let lastRefill: number;
let costPerItem: number;
let throttleOnce: string | undefined;

const idOf = (pk: string, sk: string): string => `${pk}\u0000${sk}`;
const put = (item: Item): void => {
  store.set(idOf(item.PK, item.SK), item);
};
const sortedBy = (a: Item, b: Item): number => (a.SK < b.SK ? -1 : a.SK > b.SK ? 1 : 0);
const refill = (): void => {
  tokens = Math.min(16, tokens + ((clock - lastRefill) / 1000) * 8);
  lastRefill = clock;
};

const deps = (extra: PurgeDeps = {}): PurgeDeps => ({
  nowMs: () => clock,
  sleep: (ms) => {
    clock += ms;
    return Promise.resolve();
  },
  s3: s3Client,
  ...extra,
});

const installTable = (): void => {
  ddb.on(QueryCommand).callsFake((input: Record<string, unknown>) => {
    const values = input.ExpressionAttributeValues as Record<string, string>;
    const limit = (input.Limit as number | undefined) ?? 1000;
    const start = input.ExclusiveStartKey as Record<string, string> | undefined;
    if (input.IndexName === 'GSI1') {
      const all = [...store.values()]
        .filter(
          (i) =>
            i.GSI1PK === values[':pk'] &&
            typeof i.GSI1SK === 'string' &&
            i.GSI1SK.startsWith(values[':p']!),
        )
        .sort((a, b) =>
          `${a.GSI1SK as string}|${a.PK}|${a.SK}`.localeCompare(
            `${b.GSI1SK as string}|${b.PK}|${b.SK}`,
          ),
        );
      const from = start
        ? all.findIndex(
            (i) => i.GSI1SK === start.GSI1SK && i.PK === start.PK && i.SK === start.SK,
          ) + 1
        : 0;
      const page = all.slice(from, from + limit);
      const last = page.at(-1);
      return {
        Items: page.map((i) => ({ PK: i.PK })),
        ...(from + limit < all.length && last
          ? {
              LastEvaluatedKey: {
                PK: last.PK,
                SK: last.SK,
                GSI1PK: last.GSI1PK,
                GSI1SK: last.GSI1SK,
              },
            }
          : {}),
      };
    }
    log.push(`query:${values[':pk']}`);
    const prefix = values[':p'];
    const all = [...store.values()]
      .filter((i) => i.PK === values[':pk'] && (prefix === undefined || i.SK.startsWith(prefix)))
      .sort(sortedBy);
    const from = start ? all.findIndex((i) => i.SK === start.SK) + 1 : 0;
    const page = all.slice(from, from + limit);
    return {
      Items: page,
      ...(from + limit < all.length && page.at(-1)
        ? { LastEvaluatedKey: { PK: page.at(-1)!.PK, SK: page.at(-1)!.SK } }
        : {}),
    };
  });
  ddb.on(BatchWriteCommand).callsFake((input: Record<string, unknown>) => {
    if (throttleOnce) {
      const name = throttleOnce;
      throttleOnce = undefined;
      throw Object.assign(new Error('throttled'), { name });
    }
    refill();
    const requests = Object.values(
      input.RequestItems as Record<
        string,
        { DeleteRequest: { Key: { PK: string; SK: string } } }[]
      >,
    )[0]!;
    const unprocessed: typeof requests = [];
    for (const r of requests) {
      if (unprocessed.length === 0 && tokens >= costPerItem) {
        tokens -= costPerItem;
        const { PK, SK } = r.DeleteRequest.Key;
        store.delete(idOf(PK, SK));
        log.push(`del:${PK}|${SK}`);
      } else {
        unprocessed.push(r);
      }
    }
    return Promise.resolve({
      UnprocessedItems: unprocessed.length > 0 ? { 'main-table': unprocessed } : {},
    });
  });
  ddb.on(DeleteCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
    store.delete(idOf(input.Key.PK, input.Key.SK));
    log.push(`del:${input.Key.PK}|${input.Key.SK}`);
    return {};
  });
  ddb.on(UpdateCommand).resolves({});
};

const seed = (pets: number, perPet: number, imports: number, perImport: number, docs: number) => {
  put({ PK: `USER#${SUB}`, SK: 'PROFILE', GSI1PK: undefined });
  put({ PK: `USER#${SUB}`, SK: 'ACTIVITY' });
  put({ PK: `USER#${SUB}`, SK: 'ICS#feed1', tokenHash: 'hash1' });
  put({ PK: 'ICS#hash1', SK: 'FEED' });
  for (let d = 0; d < docs; d += 1)
    put({ PK: `USER#${SUB}`, SK: `DOC#${String(d).padStart(4, '0')}` });
  for (let p = 0; p < pets; p += 1) {
    const id = `pet${p}`;
    put({ PK: `PET#${id}`, SK: 'META', GSI1PK: `USER#${SUB}`, GSI1SK: `PET#active#${id}` });
    // a decoy GSI1 entry on the same partition with another prefix
    put({
      PK: `PET#${id}`,
      SK: 'RSER#1',
      GSI1PK: `USER#${SUB}`,
      GSI1SK: `RSER#${id}#1`,
    });
    for (let r = 0; r < perPet; r += 1)
      put({ PK: `PET#${id}`, SK: `REC#${String(r).padStart(4, '0')}` });
  }
  for (let i = 0; i < imports; i += 1) {
    const id = `imp${i}`;
    put({ PK: `IMPORT#${id}`, SK: 'META', GSI1PK: `USER#${SUB}`, GSI1SK: `IMPORT#2026#${id}` });
    for (let r = 0; r < perImport; r += 1) put({ PK: `IMPORT#${id}`, SK: `FILE#${r}` });
  }
  // another user's data must survive
  put({ PK: 'USER#other', SK: 'PROFILE' });
  put({ PK: 'PET#foreign', SK: 'META', GSI1PK: 'USER#other', GSI1SK: 'PET#active#foreign' });
};

const run = async (unit: (typeof PURGE_UNITS)[number], extra: PurgeDeps = {}) => {
  let cursor: string | undefined;
  let calls = 0;
  const durations: number[] = [];
  for (;;) {
    const startedAt = clock;
    const out = await purgeUnit(
      { deletionId: DELETION_ID, sub: SUB, unit, ...(cursor !== undefined && { cursor }) },
      deps(extra),
    );
    calls += 1;
    durations.push(clock - startedAt);
    if (out.done) return { calls, durations };
    expect(out.cursor).toBeTypeOf('string');
    cursor = out.cursor;
    if (calls > 200) throw new Error('did not converge');
  }
};

const ownedKeys = (): Item[] =>
  [...store.values()].filter(
    (i) => i.PK.includes(SUB) || /^(PET#pet|IMPORT#imp|ICS#hash)/.test(i.PK),
  );

beforeEach(() => {
  process.env.MAIN_TABLE_NAME = 'main-table';
  process.env.USER_POOL_ID = 'eu-west-1_TEST';
  process.env.DOCUMENTS_BUCKET = 'docs-bucket';
  process.env.EXPORTS_BUCKET = 'exports-bucket';
  ddb.reset();
  cognito.reset();
  s3.reset();
  h.audit.mockReset().mockResolvedValue(undefined);
  store = new Map();
  log = [];
  clock = 0;
  tokens = 16;
  lastRefill = 0;
  costPerItem = 0; // free unless a test sets a capacity
  throttleOnce = undefined;
  installTable();
  cognito.on(AdminUserGlobalSignOutCommand).callsFake(() => {
    log.push('cognito:signout');
    return {};
  });
  cognito.on(AdminDeleteUserCommand).callsFake(() => {
    log.push('cognito:delete');
    return {};
  });
});

describe('event and unit order', () => {
  it('[FR-024] [NFR-020] identity is always the first unit and complete the last (F-04)', () => {
    expect(PURGE_UNITS[0]).toBe('identity');
    expect(PURGE_UNITS.at(-1)).toBe('complete');
    expect(PURGE_UNITS.indexOf('user-partition')).toBeGreaterThan(PURGE_UNITS.indexOf('s3'));
  });

  it('[NFR-011] validates the event (GUID sub, known unit, no extra keys)', () => {
    const ok = { deletionId: DELETION_ID, sub: SUB, unit: 'pets' };
    expect(PurgeEventSchema.safeParse(ok).success).toBe(true);
    expect(PurgeEventSchema.safeParse({ ...ok, unit: 'everything' }).success).toBe(false);
    expect(PurgeEventSchema.safeParse({ ...ok, sub: 'not-a-sub' }).success).toBe(false);
    expect(PurgeEventSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it('[NFR-011] the Lambda handler rejects an invalid event', async () => {
    await expect(handler({ unit: 'pets' })).rejects.toThrow();
  });

  it('[US-011] [FR-024] [FR-025] running every unit in order: Cognito user deleted before any DynamoDB or S3 call (F-04)', async () => {
    seed(2, 3, 1, 2, 3);
    put({ PK: 'EVIDENCE', SK: 'X' });
    s3.on(ListObjectVersionsCommand).callsFake(() => {
      log.push('s3:list');
      return { Versions: [] };
    });
    for (const unit of PURGE_UNITS) await run(unit);
    expect(log.slice(0, 2)).toEqual(['cognito:signout', 'cognito:delete']);
    const firstData = log.findIndex(
      (l) => l.startsWith('query:') || l.startsWith('del:') || l.startsWith('s3:'),
    );
    expect(firstData).toBeGreaterThan(1);
    expect(ownedKeys()).toEqual([]);
    expect(store.has(idOf('USER#other', 'PROFILE'))).toBe(true);
    expect(store.has(idOf('PET#foreign', 'META'))).toBe(true);
  });
});

describe('identity unit', () => {
  it('[FR-025] signs the user out globally, then deletes the Cognito user, touching no data', async () => {
    const out = await purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 'identity' }, deps());
    expect(out).toEqual({ done: true });
    expect(cognito.commandCalls(AdminUserGlobalSignOutCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_TEST',
      Username: SUB,
    });
    expect(cognito.commandCalls(AdminDeleteUserCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_TEST',
      Username: SUB,
    });
    expect(log).toEqual(['cognito:signout', 'cognito:delete']);
    expect(ddb.calls()).toHaveLength(0);
  });

  it('[FR-025] a user that no longer exists is done (idempotent re-run)', async () => {
    cognito
      .on(AdminUserGlobalSignOutCommand)
      .rejects(Object.assign(new Error('gone'), { name: 'UserNotFoundException' }));
    expect(
      await purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 'identity' }, deps()),
    ).toEqual({
      done: true,
    });
    cognito.reset();
    cognito.on(AdminUserGlobalSignOutCommand).resolves({});
    cognito
      .on(AdminDeleteUserCommand)
      .rejects(Object.assign(new Error('gone'), { name: 'UserNotFoundException' }));
    expect(
      await purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 'identity' }, deps()),
    ).toEqual({
      done: true,
    });
  });

  it('[FR-025] any other Cognito failure fails the task (Step Functions retries)', async () => {
    cognito
      .on(AdminDeleteUserCommand)
      .rejects(Object.assign(new Error('slow'), { name: 'TooManyRequestsException' }));
    await expect(
      purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 'identity' }, deps()),
    ).rejects.toThrow();
  });
});

describe('pets and imports units', () => {
  it('[CL-26] [NFR-020] 010: the pet partition purge removes its TRIPREF# links, other pets kept', async () => {
    seed(2, 0, 0, 0, 0);
    put({ PK: 'PET#pet0', SK: 'TRIPREF#2027-01-05#01JDZ2B3C4D5E6F7G8H9J0K1L2' });
    put({ PK: 'PET#pet1', SK: 'TRIPREF#2027-01-05#01JDZ2B3C4D5E6F7G8H9J0K1L3' });
    await run('pets');
    expect(store.has(idOf('PET#pet0', 'TRIPREF#2027-01-05#01JDZ2B3C4D5E6F7G8H9J0K1L2'))).toBe(
      false,
    );
    expect(store.has(idOf('PET#pet1', 'TRIPREF#2027-01-05#01JDZ2B3C4D5E6F7G8H9J0K1L3'))).toBe(
      false,
    );
    expect([...store.values()].some((i) => i.SK.startsWith('TRIPREF#'))).toBe(false);
    expect(store.has(idOf('PET#foreign', 'META'))).toBe(true);
  });

  it('[FR-024] deletes every pet partition found through GSI1 with META last, nothing else', async () => {
    seed(3, 30, 1, 2, 2);
    await run('pets');
    expect([...store.values()].some((i) => i.PK.startsWith('PET#pet'))).toBe(false);
    for (let p = 0; p < 3; p += 1) {
      const pkId = `PET#pet${p}`;
      const deletions = log.filter((l) => l.startsWith(`del:${pkId}|`));
      expect(deletions.at(-1)).toBe(`del:${pkId}|META`);
      expect(deletions.filter((l) => l.endsWith('|META'))).toHaveLength(1);
    }
    expect(store.has(idOf('PET#foreign', 'META'))).toBe(true);
    expect(store.has(idOf('IMPORT#imp0', 'META'))).toBe(true);
    expect(store.has(idOf(`USER#${SUB}`, 'PROFILE'))).toBe(true);
  });

  it('[FR-055] [NFR-020] 003 data: 2 pets (one deleting) with identification, passport, weights and PHOTOUP# are purged, META last', async () => {
    put({ PK: `USER#${SUB}`, SK: 'PROFILE', GSI1PK: undefined });
    for (const [id, status] of [
      ['pet0', 'active'],
      ['pet1', 'deleting'],
    ] as const) {
      const PK = `PET#${id}`;
      put({ PK, SK: 'META', GSI1PK: `USER#${SUB}`, GSI1SK: `PET#${status}#${id}`, status });
      put({ PK, SK: 'IDENT' });
      put({ PK, SK: 'PASSPORT#01JFA0' });
      put({ PK, SK: 'COUNTERS' });
      for (let w = 0; w < 3; w += 1) put({ PK, SK: `WEIGHT#2026-01-0${w + 1}#w${w}` });
      put({ PK, SK: 'PHOTOUP#01JFA1', entityType: 'PetPhotoUpload' });
    }
    put({ PK: 'PET#foreign', SK: 'META', GSI1PK: 'USER#other', GSI1SK: 'PET#active#foreign' });
    await run('pets');
    expect([...store.values()].some((i) => i.PK.startsWith('PET#pet'))).toBe(false);
    for (const id of ['pet0', 'pet1']) {
      const deletions = log.filter((l) => l.startsWith(`del:PET#${id}|`));
      expect(deletions).toHaveLength(8);
      expect(deletions.at(-1)).toBe(`del:PET#${id}|META`);
      expect(deletions).toContain(`del:PET#${id}|PHOTOUP#01JFA1`);
    }
    expect(store.has(idOf('PET#foreign', 'META'))).toBe(true);
  });

  it('[FR-024] deletes import partitions with META last', async () => {
    seed(1, 2, 2, 40, 0);
    await run('imports');
    expect([...store.values()].some((i) => i.PK.startsWith('IMPORT#imp'))).toBe(false);
    for (const id of ['imp0', 'imp1']) {
      expect(log.filter((l) => l.startsWith(`del:IMPORT#${id}|`)).at(-1)).toBe(
        `del:IMPORT#${id}|META`,
      );
    }
    expect(store.has(idOf('PET#pet0', 'META'))).toBe(true);
  });

  it('[NFR-020] idempotent: a second run finds nothing and deletes nothing', async () => {
    seed(2, 5, 0, 0, 0);
    await run('pets');
    const before = log.filter((l) => l.startsWith('del:')).length;
    const again = await purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 'pets' }, deps());
    expect(again).toEqual({ done: true });
    expect(log.filter((l) => l.startsWith('del:')).length).toBe(before);
  });

  it('[NFR-020] a crash mid-partition is safe: restarting without a cursor still deletes META last', async () => {
    seed(1, 60, 0, 0, 0);
    // stop the first attempt almost at once (budget 0): no work is done, then a fresh run completes
    const first = await purgeUnit(
      { deletionId: DELETION_ID, sub: SUB, unit: 'pets' },
      deps({ budgetMs: 0 }),
    );
    expect(first.done).toBe(false);
    await run('pets');
    expect(log.filter((l) => l.startsWith('del:PET#pet0|')).at(-1)).toBe('del:PET#pet0|META');
  });

  it('[NFR-020] retries a throttling error of BatchWriteItem', async () => {
    seed(1, 3, 0, 0, 0);
    throttleOnce = 'ProvisionedThroughputExceededException';
    await run('pets');
    expect([...store.values()].some((i) => i.PK === 'PET#pet0')).toBe(false);
  });

  it('[NFR-020] any other DynamoDB error fails the task', async () => {
    seed(1, 3, 0, 0, 0);
    throttleOnce = 'AccessDeniedException';
    await expect(
      purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 'pets' }, deps()),
    ).rejects.toThrow('throttled');
  });
});

describe('grants unit', () => {
  it('[FR-026] [US-011] is invoked and returns done without touching anything (CL-15)', async () => {
    seed(1, 1, 1, 1, 1);
    const before = store.size;
    expect(await purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 'grants' }, deps())).toEqual({
      done: true,
    });
    expect(store.size).toBe(before);
    expect(ddb.calls()).toHaveLength(0);
    expect(s3.calls()).toHaveLength(0);
  });
});

describe('lookups unit', () => {
  it('[FR-024] deletes the calendar-feed pointer of each feed and keeps the owner items', async () => {
    seed(0, 0, 0, 0, 0);
    await run('lookups');
    expect(store.has(idOf('ICS#hash1', 'FEED'))).toBe(false);
    expect(store.has(idOf(`USER#${SUB}`, 'ICS#feed1'))).toBe(true);
  });
});

describe('s3 unit', () => {
  it('[FR-024] [FR-025] deletes all versions and delete markers under the seven user prefixes (incl. 007 imports) with their VersionId', async () => {
    const objects: Record<string, { Key: string; VersionId: string }[]> = {
      'docs-bucket|vault/': [
        { Key: `vault/${SUB}/a.pdf`, VersionId: 'v1' },
        { Key: `vault/${SUB}/a.pdf`, VersionId: 'v2' },
      ],
      'docs-bucket|photos/': [{ Key: `photos/${SUB}/p.jpg`, VersionId: 'v3' }],
      'exports-bucket|exports/': [{ Key: `exports/${SUB}/e.zip`, VersionId: 'v4' }],
    };
    const markers: Record<string, { Key: string; VersionId: string }[]> = {
      'docs-bucket|uploads/': [{ Key: `uploads/${SUB}/u.png`, VersionId: 'm1' }],
    };
    const listed: string[] = [];
    s3.on(ListObjectVersionsCommand).callsFake((input: { Bucket: string; Prefix: string }) => {
      listed.push(`${input.Bucket}|${input.Prefix}`);
      const k = `${input.Bucket}|${input.Prefix.split('/')[0]}/`;
      return { Versions: objects[k] ?? [], DeleteMarkers: markers[k] ?? [] };
    });
    s3.on(DeleteObjectsCommand).callsFake(
      (input: { Bucket: string; Delete: { Objects: { Key: string }[] } }) => {
        const first = input.Delete.Objects[0]!.Key.split('/')[0]!;
        const k = `${input.Bucket}|${first}/`;
        delete objects[k];
        delete markers[k];
        return {};
      },
    );
    await run('s3');
    expect(new Set(listed)).toEqual(
      new Set([
        `docs-bucket|vault/${SUB}/`,
        `docs-bucket|uploads/${SUB}/`,
        `docs-bucket|photos/${SUB}/`,
        `docs-bucket|imports/${SUB}/`,
        `docs-bucket|uploads/${SUB}/imports/`,
        `exports-bucket|exports/${SUB}/`,
        `exports-bucket|summaries/${SUB}/`,
      ]),
    );
    const deletes = s3.commandCalls(DeleteObjectsCommand).map((c) => c.args[0].input);
    expect(deletes).toHaveLength(4);
    const vault = deletes.find(
      (d) => d.Bucket === 'docs-bucket' && d.Delete?.Objects?.[0]?.Key?.startsWith('vault/'),
    );
    expect(vault?.Delete?.Objects).toEqual([
      { Key: `vault/${SUB}/a.pdf`, VersionId: 'v1' },
      { Key: `vault/${SUB}/a.pdf`, VersionId: 'v2' },
    ]);
    const upload = deletes.find((d) => d.Delete?.Objects?.[0]?.Key?.startsWith('uploads/'));
    expect(upload?.Delete?.Objects).toEqual([{ Key: `uploads/${SUB}/u.png`, VersionId: 'm1' }]);
  });

  it('[FR-024] a failed object delete fails the task (nothing is reported done)', async () => {
    s3.on(ListObjectVersionsCommand).resolves({
      Versions: [{ Key: `vault/${SUB}/a`, VersionId: 'v' }],
    });
    s3.on(DeleteObjectsCommand).resolves({ Errors: [{ Key: 'x', Code: 'AccessDenied' }] });
    await expect(
      purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 's3' }, deps()),
    ).rejects.toThrow();
  });

  it('[NFR-020] returns a cursor when the budget is spent and resumes at the same prefix', async () => {
    s3.on(ListObjectVersionsCommand).resolves({ Versions: [] });
    const first = await purgeUnit(
      { deletionId: DELETION_ID, sub: SUB, unit: 's3' },
      deps({ budgetMs: 0 }),
    );
    expect(first.done).toBe(false);
    const second = await purgeUnit(
      { deletionId: DELETION_ID, sub: SUB, unit: 's3', cursor: first.cursor! },
      deps(),
    );
    expect(second).toEqual({ done: true });
    expect(s3.commandCalls(ListObjectVersionsCommand)).toHaveLength(7);
  });
});

describe('user-partition unit', () => {
  it('[CL-26] [NFR-020] 010: removes every TRIP# item and its RES# results of the user, other users kept', async () => {
    seed(0, 0, 0, 0, 0);
    put({ PK: `USER#${SUB}`, SK: 'TRIP#01JDZ2B3C4D5E6F7G8H9J0K1L2', entityType: 'TravelPlan' });
    put({
      PK: `USER#${SUB}`,
      SK: 'TRIP#01JDZ2B3C4D5E6F7G8H9J0K1L2#RES#2026-11-28T08:00:00.000Z',
      entityType: 'CheckResult',
    });
    put({ PK: 'USER#other', SK: 'TRIP#01JDZ2B3C4D5E6F7G8H9J0K1L9', entityType: 'TravelPlan' });
    await run('user-partition');
    expect(
      [...store.values()].some((i) => i.PK === `USER#${SUB}` && i.SK.startsWith('TRIP#')),
    ).toBe(false);
    expect(store.has(idOf('USER#other', 'TRIP#01JDZ2B3C4D5E6F7G8H9J0K1L9'))).toBe(true);
    expect(log.filter((l) => l.startsWith(`del:USER#${SUB}|`)).at(-1)).toBe(
      `del:USER#${SUB}|PROFILE`,
    );
  });

  it('[FR-024] deletes the whole USER partition with PROFILE last', async () => {
    seed(0, 0, 0, 0, 60);
    await run('user-partition');
    expect([...store.values()].some((i) => i.PK === `USER#${SUB}`)).toBe(false);
    expect(log.filter((l) => l.startsWith(`del:USER#${SUB}|`)).at(-1)).toBe(
      `del:USER#${SUB}|PROFILE`,
    );
    expect(store.has(idOf('USER#other', 'PROFILE'))).toBe(true);
  });

  it('[FR-029] [FR-024] deletes the LegalNoticeMarker of the user with the user partition', async () => {
    seed(0, 0, 0, 0, 0);
    put({
      PK: `USER#${SUB}`,
      SK: 'LEGALNOTICE#terms#0002',
      entityType: 'LegalNoticeMarker',
      sentAt: '2026-12-22T03:00:00.000Z',
    });
    put({ PK: 'USER#other', SK: 'LEGALNOTICE#terms#0002', entityType: 'LegalNoticeMarker' });
    await run('user-partition');
    expect(store.has(idOf(`USER#${SUB}`, 'LEGALNOTICE#terms#0002'))).toBe(false);
    expect(store.has(idOf('USER#other', 'LEGALNOTICE#terms#0002'))).toBe(true);
    expect(log).toContain(`del:USER#${SUB}|LEGALNOTICE#terms#0002`);
  });
});

describe('complete unit', () => {
  it('[FR-027] evidence keeps only requestedAt, completedAt, trigger and expiresAt (plus keys and type), audited once', async () => {
    const evidence = await buildEvidenceItem({
      sub: SUB,
      trigger: 'user',
      deletionId: DELETION_ID,
      requestedAt: new Date('2026-12-22T10:00:00.000Z'),
      hmac: 'a'.repeat(64),
    });
    expect(
      await purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 'complete' }, deps()),
    ).toEqual({ done: true });
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.Key).toEqual({ PK: `DELETION#${'a'.repeat(64)}`, SK: 'EVIDENCE' });
    expect(input.ConditionExpression).toBe(
      'attribute_exists(PK) AND attribute_not_exists(completedAt)',
    );
    // apply the update to the `requested` item
    const names = input.ExpressionAttributeNames!;
    const removed = String(input.UpdateExpression)
      .split('REMOVE ')[1]!
      .split(',')
      .map((n) => names[n.trim()] ?? n.trim());
    const final = Object.fromEntries(
      Object.entries(evidence).filter(([k]) => !removed.includes(k)),
    );
    expect(String(input.UpdateExpression)).toContain('SET completedAt = :now');
    expect(Object.keys(final).sort()).toEqual(
      ['PK', 'SK', 'entityType', 'expiresAt', 'requestedAt', 'trigger'].sort(),
    );
    expect(removed.sort()).toEqual(['GSI2PK', 'GSI2SK', 'deletionId', 'pendingSub']);
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit.mock.calls[0]![0]).toMatchObject({
      action: 'account.deletion.completed',
      targetId: SUB,
    });
  });

  it('[NFR-020] a re-run on an already completed evidence is done and writes no second audit entry', async () => {
    ddb
      .on(UpdateCommand)
      .rejects(Object.assign(new Error('cond'), { name: 'ConditionalCheckFailedException' }));
    expect(
      await purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 'complete' }, deps()),
    ).toEqual({ done: true });
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe('large fixture with throttled capacity (F-07)', () => {
  it('[NFR-020] [FR-024] ~1,900 WCU at 8 WCU takes >= 3 simulated minutes over several continuations, META and PROFILE last, nothing left', async () => {
    costPerItem = 2.5; // base item + LSI/GSI copies
    seed(4, 130, 2, 60, 100);
    s3.on(ListObjectVersionsCommand).resolves({ Versions: [] });
    const totalItems = ownedKeys().length;
    expect(totalItems * costPerItem).toBeGreaterThan(1_500);

    const start = clock;
    let continuations = 0;
    for (const unit of PURGE_UNITS) {
      const { calls, durations } = await run(unit);
      continuations += calls;
      // each task stops after ~45 s of work (+ one backoff wait at most)
      for (const d of durations) expect(d).toBeLessThanOrEqual(45_000 + 2_000);
    }
    const elapsed = clock - start;
    expect(elapsed).toBeGreaterThanOrEqual(180_000);
    expect(continuations).toBeGreaterThanOrEqual(PURGE_UNITS.length + 3);
    expect(ownedKeys()).toEqual([]);
    expect(store.has(idOf('USER#other', 'PROFILE'))).toBe(true);
    for (const pkId of ['PET#pet0', 'PET#pet3', 'IMPORT#imp1']) {
      expect(log.filter((l) => l.startsWith(`del:${pkId}|`)).at(-1)).toBe(`del:${pkId}|META`);
    }
    expect(log.filter((l) => l.startsWith(`del:USER#${SUB}|`)).at(-1)).toBe(
      `del:USER#${SUB}|PROFILE`,
    );
    expect(log.slice(0, 2)).toEqual(['cognito:signout', 'cognito:delete']);
  });
});

describe('006: documents, vet contacts and vault objects [FR-024] [FR-055] [FR-118] [NFR-020]', () => {
  const DOC = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
  const DOC2 = '9Z8Y7X6W5V4T3S2R1Q0P9N8M7K';
  const CONTACT = '01JFA2B3C4D5E6F7G8H9J0K1V1';
  const REC = '7K2M3N4P5Q6R7S8T9V0W1X2Y3Z';

  const seed006 = (): void => {
    seed(1, 1, 0, 0, 0);
    put({ PK: `USER#${SUB}`, SK: `DOC#${DOC}`, entityType: 'Document', status: 'available' });
    put({ PK: `USER#${SUB}`, SK: `DOC#${DOC2}`, entityType: 'Document', status: 'deleting' });
    put({ PK: `USER#${SUB}`, SK: `CONTACT#${CONTACT}`, entityType: 'VetContact' });
    put({ PK: `PET#pet0`, SK: `PDOC#${DOC}`, entityType: 'PetDocumentLink' });
    put({ PK: `PET#pet0`, SK: `LINK#REC#${REC}#DOC#${DOC}`, entityType: 'RecordDocumentLink' });
    put({ PK: `PET#pet0`, SK: `LINK#DOC#${DOC}#REC#${REC}`, entityType: 'RecordDocumentLink' });
    // another account must survive
    put({ PK: 'USER#other', SK: `DOC#${DOC}`, entityType: 'Document' });
    put({ PK: 'USER#other', SK: `CONTACT#${CONTACT}`, entityType: 'VetContact' });
  };

  it('[FR-024] [NFR-020] the registry plan puts Document and VetContact in the user-partition unit and the link items in the pets unit', async () => {
    const { purgePlan } = await import('./registry.ts');
    const plan = purgePlan();
    expect(plan['user-partition']).toEqual(expect.arrayContaining(['Document', 'VetContact']));
    expect(plan.pets).toEqual(expect.arrayContaining(['PetDocumentLink', 'RecordDocumentLink']));
    expect(plan.s3).toContain('Document');
  });

  it('[FR-024] [FR-055] deletes documents (any status), contacts and the pet link items, PROFILE last, and keeps another account', async () => {
    seed006();
    await run('pets');
    for (const sk of [`PDOC#${DOC}`, `LINK#REC#${REC}#DOC#${DOC}`, `LINK#DOC#${DOC}#REC#${REC}`])
      expect(store.has(idOf('PET#pet0', sk))).toBe(false);
    await run('user-partition');
    for (const sk of [`DOC#${DOC}`, `DOC#${DOC2}`, `CONTACT#${CONTACT}`])
      expect(store.has(idOf(`USER#${SUB}`, sk))).toBe(false);
    expect(log.filter((l) => l.startsWith(`del:USER#${SUB}|`)).at(-1)).toBe(
      `del:USER#${SUB}|PROFILE`,
    );
    expect(store.has(idOf('USER#other', `DOC#${DOC}`))).toBe(true);
    expect(store.has(idOf('USER#other', `CONTACT#${CONTACT}`))).toBe(true);
  });

  it('[FR-024] [FR-118] [NFR-020] the s3 unit removes every version of the vault originals, renditions and the staged uploads/<sub>/docs objects', async () => {
    const vault = [
      { Key: `vault/${SUB}/${DOC}/original`, VersionId: 'v1' },
      { Key: `vault/${SUB}/${DOC}/original`, VersionId: 'v2' },
      { Key: `vault/${SUB}/${DOC}/pages/1.webp`, VersionId: 'v3' },
      { Key: `vault/${SUB}/${DOC}/thumb.webp`, VersionId: 'v4' },
    ];
    const staged = [{ Key: `uploads/${SUB}/docs/${DOC2}`, VersionId: 'u1' }];
    let remaining: Record<string, { Key: string; VersionId: string }[]> = {
      [`docs-bucket|vault/${SUB}/`]: vault,
      [`docs-bucket|uploads/${SUB}/`]: staged,
    };
    s3.on(ListObjectVersionsCommand).callsFake((input: { Bucket: string; Prefix: string }) => ({
      Versions: remaining[`${input.Bucket}|${input.Prefix}`] ?? [],
    }));
    s3.on(DeleteObjectsCommand).callsFake(
      (input: { Bucket: string; Delete: { Objects: { Key: string }[] } }) => {
        const first = input.Delete.Objects[0]!.Key;
        remaining = Object.fromEntries(
          Object.entries(remaining).filter(([k]) => !first.startsWith(k.split('|')[1]!)),
        );
        return {};
      },
    );
    await run('s3');
    const deletes = s3.commandCalls(DeleteObjectsCommand).map((c) => c.args[0].input);
    const objects = deletes.flatMap((d) => d.Delete?.Objects ?? []);
    expect(objects).toEqual(expect.arrayContaining([...vault, ...staged]));
    expect(objects).toHaveLength(vault.length + staged.length);
    expect(deletes.every((d) => d.Bucket === 'docs-bucket')).toBe(true);
    expect(remaining).toEqual({});
  });

  it('[NFR-020] a second run of the user-partition unit after 006 data is gone deletes nothing', async () => {
    seed006();
    await run('pets');
    await run('user-partition');
    const before = log.filter((l) => l.startsWith('del:')).length;
    expect(
      await purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 'user-partition' }, deps()),
    ).toEqual({ done: true });
    expect(log.filter((l) => l.startsWith('del:')).length).toBe(before);
  });
});

describe('007: AI imports, staging and outputs, AiQuotaUsage [FR-024] [FR-025] [NFR-019] [NFR-020]', () => {
  const IMP_A = '01JH8Z3K6Q2W9V7R5T4N3M2P1A';
  const IMP_B = '01JH8Z3K6Q2W9V7R5T4N3M2P1B';
  const IMP_FOREIGN = '01JH8Z3K6Q2W9V7R5T4N3M2P1Z';
  const FILE = '01JH8Z3K6Q2W9V7R5T4N3M2F01';
  const FILE2 = '01JH8Z3K6Q2W9V7R5T4N3M2F02';

  const seedImport = (id: string, owner: string, extra: Record<string, unknown> = {}): void => {
    put({
      PK: `IMPORT#${id}`,
      SK: 'META',
      entityType: 'Import',
      ownerId: owner,
      GSI1PK: `USER#${owner}`,
      GSI1SK: `IMPORT#2026-12-26T09:12:03.120Z#${id}`,
      ...extra,
    });
    put({ PK: `IMPORT#${id}`, SK: `FILE#${FILE}`, entityType: 'ImportFile' });
    put({ PK: `IMPORT#${id}`, SK: `FILE#${FILE2}`, entityType: 'ImportFile' });
    for (let p = 1; p <= 3; p += 1)
      put({
        PK: `IMPORT#${id}`,
        SK: `PAGE#${FILE}#${String(p).padStart(3, '0')}`,
        entityType: 'ImportPageResult',
      });
    put({
      PK: `IMPORT#${id}`,
      SK: `PROP#g1#rabies_vaccination#01JH90K6Q2W9V7R5T4N3M2P1C`,
      entityType: 'ExtractionProposal',
    });
    put({
      PK: `IMPORT#${id}`,
      SK: `RPROP#01JH95K6Q2W9V7R5T4N3M2P1D`,
      entityType: 'ReminderProposal',
    });
  };
  const seed007 = (): void => {
    seed(1, 1, 0, 0, 0);
    // a confirmed import (META history kept, no expiresAt), a draft one with a TTL, a discarded one mid-way
    seedImport(IMP_A, SUB, { status: 'confirmed', confirmedAt: '2026-12-26T10:00:00.000Z' });
    seedImport(IMP_B, SUB, { status: 'draft', expiresAt: 1800868323 });
    put({
      PK: `USER#${SUB}`,
      SK: 'QUOTA#2026-12',
      entityType: 'AiQuotaUsage',
      importsCounted: 3,
      importsCommitted: 2,
      pages: 14,
    });
    put({ PK: `USER#${SUB}`, SK: 'QUOTA#2026-11', entityType: 'AiQuotaUsage', importsCounted: 1 });
    // another account must survive, quota included
    seedImport(IMP_FOREIGN, 'other', { status: 'confirmed' });
    put({ PK: 'USER#other', SK: 'QUOTA#2026-12', entityType: 'AiQuotaUsage', importsCounted: 5 });
    put({ PK: 'AISPEND#2026-12', SK: 'TOTAL', entityType: 'AiSpend', spentMicroUsd: 18450 });
  };

  it('[FR-024] [NFR-020] the registry plan purges the five import types with the import partition, AiQuotaUsage with the user partition, and not AiSpend', async () => {
    const { purgePlan } = await import('./registry.ts');
    const plan = purgePlan();
    expect(plan.imports).toEqual(
      expect.arrayContaining([
        'Import',
        'ImportFile',
        'ImportPageResult',
        'ExtractionProposal',
        'ReminderProposal',
      ]),
    );
    expect(plan['user-partition']).toContain('AiQuotaUsage');
    expect(plan.s3).toContain('Import');
    for (const unit of Object.values(plan)) expect(unit as string[]).not.toContain('AiSpend');
  });

  it('[FR-024] [NFR-020] the imports unit deletes every import partition of the user (any status), META last, and keeps another account', async () => {
    seed007();
    await run('imports');
    expect([...store.values()].some((i) => i.PK === `IMPORT#${IMP_A}`)).toBe(false);
    expect([...store.values()].some((i) => i.PK === `IMPORT#${IMP_B}`)).toBe(false);
    for (const id of [IMP_A, IMP_B]) {
      const deletions = log.filter((l) => l.startsWith(`del:IMPORT#${id}|`));
      expect(deletions).toHaveLength(8);
      expect(deletions.at(-1)).toBe(`del:IMPORT#${id}|META`);
      expect(deletions.filter((l) => l.endsWith('|META'))).toHaveLength(1);
      for (const prefix of ['FILE#', 'PAGE#', 'PROP#', 'RPROP#'])
        expect(deletions.some((l) => l.includes(`|${prefix}`))).toBe(true);
    }
    // foreign import, pets, user partition (quota included) and the spend aggregate are untouched
    expect(store.has(idOf(`IMPORT#${IMP_FOREIGN}`, 'META'))).toBe(true);
    expect(store.has(idOf(`IMPORT#${IMP_FOREIGN}`, `FILE#${FILE}`))).toBe(true);
    expect(store.has(idOf('PET#pet0', 'META'))).toBe(true);
    expect(store.has(idOf(`USER#${SUB}`, 'QUOTA#2026-12'))).toBe(true);
    expect(store.has(idOf('AISPEND#2026-12', 'TOTAL'))).toBe(true);
  });

  it('[NFR-020] a crash mid-import is safe: a restart without cursor still deletes META last, and a second run deletes nothing', async () => {
    seed007();
    const first = await purgeUnit(
      { deletionId: DELETION_ID, sub: SUB, unit: 'imports' },
      deps({ budgetMs: 0 }),
    );
    expect(first.done).toBe(false);
    await run('imports');
    for (const id of [IMP_A, IMP_B])
      expect(log.filter((l) => l.startsWith(`del:IMPORT#${id}|`)).at(-1)).toBe(
        `del:IMPORT#${id}|META`,
      );
    const before = log.filter((l) => l.startsWith('del:')).length;
    expect(await purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 'imports' }, deps())).toEqual(
      { done: true },
    );
    expect(log.filter((l) => l.startsWith('del:')).length).toBe(before);
  });

  it('[FR-024] [NFR-020] the user-partition unit removes the AiQuotaUsage counters of every month, PROFILE last, and keeps the quota of another account', async () => {
    seed007();
    await run('user-partition');
    expect(store.has(idOf(`USER#${SUB}`, 'QUOTA#2026-12'))).toBe(false);
    expect(store.has(idOf(`USER#${SUB}`, 'QUOTA#2026-11'))).toBe(false);
    expect(log.filter((l) => l.startsWith(`del:USER#${SUB}|`)).at(-1)).toBe(
      `del:USER#${SUB}|PROFILE`,
    );
    expect(store.has(idOf('USER#other', 'QUOTA#2026-12'))).toBe(true);
    expect(store.has(idOf('AISPEND#2026-12', 'TOTAL'))).toBe(true);
    // the import partitions are not part of this unit
    expect(store.has(idOf(`IMPORT#${IMP_A}`, 'META'))).toBe(true);
  });

  it('[FR-024] [FR-025] [NFR-020] the s3 unit removes every version and delete marker of the staging uploads and of the outputs (original, pages), in the documents bucket only', async () => {
    const staging = `uploads/${SUB}/imports/${IMP_A}/${FILE}`;
    const original = `imports/${SUB}/${IMP_A}/${FILE}/original`;
    const page1 = `imports/${SUB}/${IMP_A}/${FILE}/pages/1.webp`;
    const page2 = `imports/${SUB}/${IMP_B}/${FILE2}/pages/2.webp`;
    const foreign = `imports/other-sub/${IMP_FOREIGN}/${FILE}/original`;
    let objects: { Key: string; VersionId: string; marker?: boolean }[] = [
      { Key: staging, VersionId: 's1' },
      { Key: staging, VersionId: 's2' },
      { Key: original, VersionId: 'o1' },
      { Key: page1, VersionId: 'p1' },
      { Key: page1, VersionId: 'p1-marker', marker: true },
      { Key: page2, VersionId: 'p2' },
      { Key: foreign, VersionId: 'f1' },
    ];
    s3.on(ListObjectVersionsCommand).callsFake((input: { Bucket: string; Prefix: string }) => {
      const hit = objects.filter(
        (o) => input.Bucket === 'docs-bucket' && o.Key.startsWith(input.Prefix),
      );
      return {
        Versions: hit.filter((o) => !o.marker).map(({ Key, VersionId }) => ({ Key, VersionId })),
        DeleteMarkers: hit
          .filter((o) => o.marker)
          .map(({ Key, VersionId }) => ({ Key, VersionId })),
      };
    });
    s3.on(DeleteObjectsCommand).callsFake(
      (input: { Bucket: string; Delete: { Objects: { Key: string; VersionId: string }[] } }) => {
        expect(input.Bucket).toBe('docs-bucket');
        for (const d of input.Delete.Objects) {
          expect(d.VersionId).toBeTypeOf('string');
          objects = objects.filter((o) => !(o.Key === d.Key && o.VersionId === d.VersionId));
        }
        return {};
      },
    );
    await run('s3');
    expect(objects).toEqual([{ Key: foreign, VersionId: 'f1' }]);
    const deleted = s3
      .commandCalls(DeleteObjectsCommand)
      .flatMap((c) => c.args[0].input.Delete?.Objects ?? []);
    expect(deleted).toEqual(
      expect.arrayContaining([
        { Key: staging, VersionId: 's1' },
        { Key: staging, VersionId: 's2' },
        { Key: original, VersionId: 'o1' },
        { Key: page1, VersionId: 'p1' },
        { Key: page1, VersionId: 'p1-marker' },
        { Key: page2, VersionId: 'p2' },
      ]),
    );
    expect(deleted.some((d) => d.Key === foreign)).toBe(false);
    const listedPrefixes = s3
      .commandCalls(ListObjectVersionsCommand)
      .map((c) => `${c.args[0].input.Bucket}|${c.args[0].input.Prefix}`);
    expect(listedPrefixes).toEqual(
      expect.arrayContaining([
        `docs-bucket|imports/${SUB}/`,
        `docs-bucket|uploads/${SUB}/imports/`,
      ]),
    );
  });

  it('[NFR-020] the s3 unit is idempotent: with nothing left it deletes nothing and finishes', async () => {
    s3.on(ListObjectVersionsCommand).resolves({ Versions: [] });
    expect(await purgeUnit({ deletionId: DELETION_ID, sub: SUB, unit: 's3' }, deps())).toEqual({
      done: true,
    });
    expect(s3.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
  });
});

describe('008: feedback purge, AiConfig stays global [FR-212] [FR-024] [NFR-020]', () => {
  const FB_OPEN = '01JG3K6Q2W9V7R5T4N3M2P1AAA';
  const FB_RESOLVED = '01JG3M6Q2W9V7R5T4N3M2P1BBB';

  const seed008 = (): void => {
    seed(0, 0, 0, 0, 0);
    put({
      PK: `USER#${SUB}`,
      SK: `FEEDBACK#${FB_OPEN}`,
      entityType: 'Feedback',
      GSI2PK: 'FEEDBACK#open',
      status: 'open',
    });
    put({
      PK: `USER#${SUB}`,
      SK: `FEEDBACK#${FB_RESOLVED}`,
      entityType: 'Feedback',
      GSI2PK: 'FEEDBACK#resolved',
      status: 'resolved',
      expiresAt: 1830528000,
    });
    put({ PK: 'USER#other', SK: `FEEDBACK#${FB_OPEN}`, entityType: 'Feedback', status: 'open' });
    put({ PK: 'CONFIG#ai', SK: 'CURRENT', entityType: 'AiConfig', version: 3 });
    put({
      PK: 'CONFIG#ai',
      SK: 'HIST#2026-12-28T09:00:00.000Z#000003',
      entityType: 'AiConfigHistory',
    });
  };

  it('[FR-212] [NFR-020] the registry plan purges Feedback with the user partition and never AiConfig', async () => {
    const { purgePlan } = await import('./registry.ts');
    const plan = purgePlan();
    expect(plan['user-partition']).toContain('Feedback');
    for (const unit of Object.values(plan)) {
      expect(unit as string[]).not.toContain('AiConfig');
      expect(unit as string[]).not.toContain('AiConfigHistory');
    }
  });

  it('[FR-212] [FR-024] [NFR-020] the user-partition unit deletes open and resolved feedback of the user only', async () => {
    seed008();
    await run('user-partition');
    expect(store.has(idOf(`USER#${SUB}`, `FEEDBACK#${FB_OPEN}`))).toBe(false);
    expect(store.has(idOf(`USER#${SUB}`, `FEEDBACK#${FB_RESOLVED}`))).toBe(false);
    expect(log).toContain(`del:USER#${SUB}|FEEDBACK#${FB_OPEN}`);
    expect(log).toContain(`del:USER#${SUB}|FEEDBACK#${FB_RESOLVED}`);
    expect(store.has(idOf('USER#other', `FEEDBACK#${FB_OPEN}`))).toBe(true);
  });

  it('[FR-212] [NFR-020] AiConfig and its history are global and survive every purge unit', async () => {
    seed008();
    for (const unit of ['pets', 'imports', 'grants', 'lookups', 'user-partition'] as const)
      await run(unit);
    expect(store.has(idOf('CONFIG#ai', 'CURRENT'))).toBe(true);
    expect(store.has(idOf('CONFIG#ai', 'HIST#2026-12-28T09:00:00.000Z#000003'))).toBe(true);
  });
});

describe('009: RULES# global items survive, rules_stale notifications purged [FR-205] [NFR-020]', () => {
  const NOTIF_STALE = '01JH4K6Q2W9V7R5T4N3M2P1CCC';
  const RUN_AT = '2026-12-28T09:00:00.000Z';

  const seed009 = (): void => {
    seed(0, 0, 0, 0, 0);
    put({
      PK: `USER#${SUB}`,
      SK: `NOTIF#${NOTIF_STALE}`,
      entityType: 'Notification',
      type: 'rules_stale',
    });
    put({
      PK: 'USER#other',
      SK: `NOTIF#${NOTIF_STALE}`,
      entityType: 'Notification',
      type: 'rules_stale',
    });
    put({ PK: 'RULES#eu-internal', SK: 'CATALOG', entityType: 'RulesCatalog', version: 2 });
    put({ PK: 'RULES#eu-internal', SK: 'VER#2026.0001', entityType: 'RulesVersion' });
    put({
      PK: 'RULES#eu-internal',
      SK: 'VERIFY#2026.0001#RULE-RAB-1#2026-11-10T14:00:00Z',
      entityType: 'RulesVerification',
      verifiedBy: SUB,
    });
    put({
      PK: 'RULES#eu-internal',
      SK: `RUN#2026.0001#${RUN_AT}`,
      entityType: 'ReferenceCaseRun',
    });
  };

  it('[FR-205] [NFR-020] the user-partition unit deletes the user rules_stale notification and keeps another account', async () => {
    seed009();
    await run('user-partition');
    expect(store.has(idOf(`USER#${SUB}`, `NOTIF#${NOTIF_STALE}`))).toBe(false);
    expect(log).toContain(`del:USER#${SUB}|NOTIF#${NOTIF_STALE}`);
    expect(store.has(idOf('USER#other', `NOTIF#${NOTIF_STALE}`))).toBe(true);
  });

  it('[FR-205] [NFR-020] every purge unit leaves the RULES# global items untouched, including the staff identifier of a verification', async () => {
    seed009();
    for (const unit of ['pets', 'imports', 'grants', 'lookups', 'user-partition'] as const)
      await run(unit);
    expect(store.has(idOf('RULES#eu-internal', 'CATALOG'))).toBe(true);
    expect(store.has(idOf('RULES#eu-internal', 'VER#2026.0001'))).toBe(true);
    expect(
      store.get(idOf('RULES#eu-internal', 'VERIFY#2026.0001#RULE-RAB-1#2026-11-10T14:00:00Z'))
        ?.verifiedBy,
    ).toBe(SUB);
    expect(store.has(idOf('RULES#eu-internal', `RUN#2026.0001#${RUN_AT}`))).toBe(true);
    expect(log.some((l) => l.includes('RULES#'))).toBe(false);
  });
});
