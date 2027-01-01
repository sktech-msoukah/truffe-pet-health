// Test fixture (not a test file) of the 007 depth suite T031 [US-044..US-048] [FR-126] [FR-133] [FR-137] [FR-145] [FR-214]
// [NFR-012] [NFR-034]. The REAL import domain (create, submit, doc-processor imports branch, worker, retry, discard, review,
// confirm, originals, reminder proposals) runs over ONE in-memory table and ONE in-memory documents bucket. Only AWS is faked:
// DynamoDB (the expression evaluator of the 006 depth suite, `MemTable`, with a generic key-condition `Query` for the main
// table and the GSI1 / LSI1 / LSI2 indexes), S3 (versioned staging objects, the clean-tag gate on `imports/` and `vault/`,
// `ListObjectsV2`), the Lambda invokers (recorded, never run by themselves) and the clocks. No test, helper or agent calls
// Bedrock: the extractor is `FakePageExtractor` (committed fixtures) or a stub injected through `setWorkerDeps`.
//
// Interleavings: `before(match, run)` runs an action just before a matching command, `crashAt(n, when)` makes the n-th
// mutating command fail before or after its effect, `throttle(rate, seed)` makes a share of the writes throttle like a
// provisioned table (the SDK retry of three attempts is modelled, a throttled transaction is a retryable cancellation, a
// BatchWrite returns `UnprocessedItems`), `jitter(seed)` delays every command by a seeded number of microtask ticks.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- untyped response bodies and in-memory table rows of the scenario helpers */
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import {
  BatchGetCommand,
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import { sdkStreamMixin } from '@smithy/util-stream';
import { documentS3Keys, keys, s3Keys } from '@truffe-pet-health/shared/model/keys';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { vi } from 'vitest';
import { handler as docProcessorHandler } from '../../doc-processor/handler.ts';
import { setImportsDeps } from '../../doc-processor/imports.ts';
import { setOriginalsDeps } from '../../doc-processor/import-originals.ts';
import { setVaultDeps } from '../../doc-processor/vault.ts';
import { setDocumentsClock } from '../../documents/clock.ts';
import { resetDocumentsS3 } from '../../documents/storage.ts';
import { setTransactSleep } from '../../pets/common.ts';
import { resetAppLimitsCache } from '../../platform/app-config.ts';
import { resetDocClient } from '../../platform/ddb.ts';
import {
  asStructured,
  jwtEvent,
  lambdaContext,
  accessClaims,
  type Claims,
} from '../../platform/middleware/fixtures.test-helpers.ts';
import { setDefaultRateLimitDeps } from '../../platform/middleware/rate-limit.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../../platform/middleware/session-guard.ts';
import { MemTable, holds, type Row } from '../../documents/scenarios/world.ts';
import { resetSpendCache } from '../ai/spend.ts';
import { FakePageExtractor, type FixtureSet } from '../ai/fake.ts';
import type { PageExtractor } from '../ai/extractor.ts';
import { setOriginalsInvoker, type OriginalsEvent } from '../confirm/origin.ts';
import { setConfirmBudgetMs } from '../confirm/index.ts';
import { handler as apiHandler } from '../handler.ts';
import { setBatchWriteHooks } from '../repository.ts';
import { setImportsClock } from '../routes/common.ts';
import { setImportWorkerInvoker, type ImportWorkerEvent } from '../trigger.ts';
import { handler as workerHandler, setWorkerDeps } from '../worker/handler.ts';

export type { Row };
export { holds };

export const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
export const OTHER_SUB = '0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d';
export const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
export const PET2 = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
export const BUCKET = 'truffe-pet-health-dev-documents-123456789012';
export const START = new Date('2026-12-26T09:00:00.000Z');
export const MODEL_ID = 'eu.amazon.nova-lite-v1:0';

// ---------------------------------------------------------------------------
// Fixtures on disk (tests/fixtures/imports)
// ---------------------------------------------------------------------------

export type FixtureName =
  | 'passport-legacy-identification.png'
  | 'passport-legacy-rabies.png'
  | 'passport-2-identification.png'
  | 'owner-page.png'
  | 'stamped-batch.png'
  | 'rabies-no-valid-until.png'
  | 'handwritten-date.png'
  | 'prompt-injection.png'
  | 'always-unavailable.png'
  | 'blurred-page.png'
  | 'prescription-2p.pdf'
  | 'pages-21.pdf';

const FIXTURE_DIR = new URL('../../../../../tests/fixtures/imports/', import.meta.url);

export interface FixtureFile {
  name: string;
  bytes: Buffer;
  mime: string;
  sha256: string;
}

export function fixtureFile(name: FixtureName): FixtureFile {
  const bytes = readFileSync(new URL(name, FIXTURE_DIR));
  return {
    name,
    bytes,
    mime: name.endsWith('.pdf') ? 'application/pdf' : 'image/png',
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

// ---------------------------------------------------------------------------
// Table with generic key-condition queries
// ---------------------------------------------------------------------------

const INDEX_ATTRS: Record<string, [string, string]> = {
  GSI1: ['GSI1PK', 'GSI1SK'],
  GSI2: ['GSI2PK', 'GSI2SK'],
  LSI1: ['PK', 'LSI1SK'],
  LSI2: ['PK', 'LSI2SK'],
};

const project = (
  row: Row,
  expr: string | undefined,
  names: Record<string, string> | undefined,
): Row => {
  if (expr === undefined) return structuredClone(row);
  const out: Row = {};
  const res = (t: string): string => (t.startsWith('#') ? (names?.[t] ?? t) : t);
  for (const ref of expr.split(',').map((s) => s.trim())) {
    const path = ref.split('.').map(res);
    let src: any = row;
    for (const seg of path) src = src?.[seg];
    if (src === undefined) continue;
    let dst: any = out;
    path.slice(0, -1).forEach((seg) => {
      dst = dst[seg] ??= {};
    });
    dst[path[path.length - 1]!] = structuredClone(src);
  }
  return out;
};

class ImportsTable extends MemTable {
  override query(input: any): any {
    const [pkAttr, skAttr] = INDEX_ATTRS[input.IndexName as string] ?? ['PK', 'SK'];
    const names = input.ExpressionAttributeNames as Record<string, string> | undefined;
    const values = input.ExpressionAttributeValues as Record<string, unknown>;
    const tuple = (r: Row): string =>
      `${String(r[skAttr])}\u0000${String(r.PK)}\u0000${String(r.SK)}`;
    let rows = [...this.rows.values()]
      .filter((r) => r[pkAttr] !== undefined && typeof r[skAttr] === 'string')
      .filter((r) => holds(input.KeyConditionExpression, r, names, values))
      .sort((a, b) => (tuple(a) < tuple(b) ? -1 : 1));
    if (input.ScanIndexForward === false) rows.reverse();
    const start = input.ExclusiveStartKey as Row | undefined;
    if (start !== undefined) {
      const mark = tuple({ ...start, [skAttr]: start[skAttr] ?? start.SK });
      rows = rows.filter((r) =>
        input.ScanIndexForward === false ? tuple(r) < mark : tuple(r) > mark,
      );
    }
    const limit = (input.Limit as number | undefined) ?? rows.length;
    const evaluated = rows.slice(0, limit);
    const last = evaluated[evaluated.length - 1];
    const matching = evaluated.filter((r) => holds(input.FilterExpression, r, names, values));
    const lek =
      rows.length > limit && last !== undefined
        ? Object.fromEntries(
            [...new Set(['PK', 'SK', pkAttr, skAttr])]
              .filter((k) => last[k] !== undefined)
              .map((k) => [k, last[k]]),
          )
        : undefined;
    if (input.Select === 'COUNT') return { Count: matching.length };
    return {
      Items: matching.map((r) => project(r, input.ProjectionExpression, names)),
      ...(lek === undefined ? {} : { LastEvaluatedKey: lek }),
    };
  }
}

// ---------------------------------------------------------------------------
// Bucket
// ---------------------------------------------------------------------------

export interface S3Object {
  body: Buffer;
  versionId: string;
  tagging: string | undefined;
  contentType: string | undefined;
}

export class ImportsS3 {
  readonly objects = new Map<string, S3Object>();
  readonly deletedVersions: string[] = [];
  /** Every key ever written (a deleted object stays here: privacy and "nothing written" checks). */
  readonly everWritten = new Set<string>();
  private seq = 0;
  newVersion(): string {
    this.seq += 1;
    return `v${String(this.seq).padStart(6, '0')}`;
  }
  keys(prefix = ''): string[] {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
  put(key: string, body: Buffer, over: Partial<S3Object> = {}): string {
    const versionId = this.newVersion();
    this.objects.set(key, {
      body: Buffer.from(body),
      versionId,
      tagging: undefined,
      contentType: undefined,
      ...over,
    });
    this.everWritten.add(key);
    return versionId;
  }
}

// ---------------------------------------------------------------------------
// The world
// ---------------------------------------------------------------------------

export interface Cmd {
  kind:
    | 'Get'
    | 'Put'
    | 'Update'
    | 'Delete'
    | 'Transact'
    | 'Query'
    | 'BatchGet'
    | 'BatchWrite'
    | 'S3Get'
    | 'S3Put'
    | 'S3Delete'
    | 'S3DeleteMany'
    | 'S3List'
    | 'S3Head';
  input: Record<string, unknown>;
}

const MUTATING = new Set<Cmd['kind']>([
  'Put',
  'Update',
  'Delete',
  'Transact',
  'BatchWrite',
  'S3Put',
  'S3Delete',
  'S3DeleteMany',
]);

export const crashError = (): Error =>
  Object.assign(new Error('simulated crash'), { name: 'SimulatedCrash' });

const throttleError = (): Error =>
  Object.assign(new Error('Throughput exceeds the current capacity of your table'), {
    name: 'ProvisionedThroughputExceededException',
    $retryable: { throttling: true },
  });

export interface World {
  table: MemTable;
  s3: ImportsS3;
  clock: { now: Date; advance: (ms: number) => void; set: (to: Date) => void };
  log: Cmd[];
  /** `ImportWorkerEvent`s accepted by the trigger and the continuations, in order. */
  workerInvocations: ImportWorkerEvent[];
  /** `{ kind: 'import-originals' }` invokes of confirm, in order. */
  originalsInvocations: OriginalsEvent[];
  /** When set, the next invokes of the worker fail with this error (the invoke call itself, not the run). */
  failWorkerInvoke: { times: number } | undefined;
  failOriginalsInvoke: { times: number } | undefined;
  before: (match: (cmd: Cmd) => boolean, run: () => unknown) => void;
  crashAt: (n: number, when: 'before' | 'after') => void;
  mutations: () => number;
  resetCounts: () => void;
  throttle: (rate: number, seed?: number) => void;
  jitter: (seed: number | undefined) => void;
  /** Number of throttled attempts injected so far. */
  throttled: () => number;
}

export const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

interface Hook {
  match: (cmd: Cmd) => boolean;
  run: () => unknown;
}

/** SDK default: three attempts per command on a throttling error. */
const SDK_ATTEMPTS = 3;

/** Fresh table, bucket, invokers and clocks behind the two mocked clients; call in `beforeEach`. */
export function createWorld(
  ddb: AwsClientStub<DynamoDBDocumentClient>,
  s3mock: AwsClientStub<S3Client>,
): World {
  ddb.reset();
  s3mock.reset();
  resetDocClient();
  resetDocumentsS3();
  resetAppLimitsCache();
  resetSpendCache();
  clearSessionCache();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = BUCKET;
  process.env.APP_ENV = 'dev';
  process.env.ENV_NAME = 'dev';
  process.env.IMPORT_WORKER_FUNCTION_NAME = 'import-worker';
  process.env.DOC_PROCESSOR_FUNCTION_NAME = 'doc-processor';
  process.env.AWS_REGION = 'eu-west-1';
  process.env.AWS_ACCESS_KEY_ID ??= 'AKIAFAKEFAKEFAKEFAKE';
  process.env.AWS_SECRET_ACCESS_KEY ??= 'fakefakefakefakefakefakefakefakefakefake';
  delete process.env.EXTRACTOR_MODE_PARAMETER;
  delete process.env.MESSAGING_FROM_EMAIL_PARAM;
  setTransactSleep(() => Promise.resolve());
  setBatchWriteHooks({ sleep: () => Promise.resolve(), random: () => 0 });

  const table = new ImportsTable();
  const s3 = new ImportsS3();
  const hooks: Hook[] = [];
  const log: Cmd[] = [];
  let count = 0;
  let crash: { n: number; when: 'before' | 'after' } | undefined;
  let rng: (() => number) | undefined;
  let throttleRng: (() => number) | undefined;
  let throttleRate = 0;
  let throttledCount = 0;
  const clock = {
    now: new Date(START),
    advance(ms: number): void {
      clock.set(new Date(clock.now.getTime() + ms));
    },
    set(to: Date): void {
      clock.now = to;
      vi.setSystemTime(to);
    },
  };

  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(clock.now);

  const world: World = {
    table,
    s3,
    clock,
    log,
    workerInvocations: [],
    originalsInvocations: [],
    failWorkerInvoke: undefined,
    failOriginalsInvoke: undefined,
    before: (match, run) => {
      hooks.push({ match, run });
    },
    crashAt: (n, when) => {
      count = 0;
      crash = { n, when };
    },
    mutations: () => count,
    resetCounts: () => {
      count = 0;
      crash = undefined;
    },
    throttle: (rate, seed = 7) => {
      throttleRate = rate;
      throttleRng = rate > 0 ? mulberry32(seed) : undefined;
    },
    jitter: (seed) => {
      rng = seed === undefined ? undefined : mulberry32(seed);
    },
    throttled: () => throttledCount,
  };

  const shouldThrottle = (): boolean => {
    if (throttleRng === undefined || throttleRng() >= throttleRate) return false;
    throttledCount += 1;
    return true;
  };

  /** One command: delay, hooks, crash rule, throttle (with the SDK retry), effect. */
  const run = async <T>(cmd: Cmd, effect: () => T): Promise<T> => {
    log.push(cmd);
    if (rng !== undefined)
      for (let k = Math.floor(rng() * 5); k > 0; k -= 1) await Promise.resolve();
    for (let h = hooks.length - 1; h >= 0; h -= 1) {
      const hook = hooks[h]!;
      if (!hook.match(cmd)) continue;
      hooks.splice(h, 1);
      await hook.run();
    }
    let crashAfter = false;
    if (MUTATING.has(cmd.kind)) {
      count += 1;
      if (crash?.n === count) {
        const when = crash.when;
        crash = undefined;
        if (when === 'before') throw crashError();
        crashAfter = true;
      }
    }
    // Throttling of the table: single-item commands are retried by the SDK (3 attempts); a transaction answers a retryable
    // cancellation (the application retries 3 times); a BatchWrite leaves items unprocessed (handled in its effect).
    if (
      throttleRng !== undefined &&
      (cmd.kind === 'Put' ||
        cmd.kind === 'Update' ||
        cmd.kind === 'Delete' ||
        cmd.kind === 'Get' ||
        cmd.kind === 'Query' ||
        cmd.kind === 'BatchGet')
    ) {
      let attempt = 0;
      while (shouldThrottle()) {
        attempt += 1;
        if (attempt >= SDK_ATTEMPTS) throw throttleError();
      }
    }
    if (throttleRng !== undefined && cmd.kind === 'Transact' && shouldThrottle()) {
      const items = (cmd.input as any).TransactItems as unknown[];
      throw Object.assign(new Error('Transaction cancelled'), {
        name: 'TransactionCanceledException',
        CancellationReasons: items.map(() => ({ Code: 'ThrottlingError' })),
      });
    }
    const out = effect();
    if (crashAfter) throw crashError();
    return out;
  };
  const cmd = (kind: Cmd['kind'], input: unknown): Cmd => ({
    kind,
    input: input as Record<string, unknown>,
  });

  ddb.on(GetCommand).callsFake((input: any) =>
    run(cmd('Get', input), () => {
      const row = table.get(input.Key.PK, input.Key.SK);
      return {
        Item:
          row === undefined
            ? undefined
            : project(row, input.ProjectionExpression, input.ExpressionAttributeNames),
      };
    }),
  );
  ddb.on(BatchGetCommand).callsFake((input: any) =>
    run(cmd('BatchGet', input), () => ({
      Responses: Object.fromEntries(
        Object.entries(input.RequestItems as Record<string, any>).map(([name, spec]) => [
          name,
          (spec.Keys as { PK: string; SK: string }[]).flatMap((k) => {
            const row = table.get(k.PK, k.SK);
            return row === undefined
              ? []
              : [project(row, spec.ProjectionExpression, spec.ExpressionAttributeNames)];
          }),
        ]),
      ),
    })),
  );
  ddb.on(PutCommand).callsFake((input: any) =>
    run(cmd('Put', input), () => {
      table.doPut(input);
      return {};
    }),
  );
  ddb.on(UpdateCommand).callsFake((input: any) =>
    run(cmd('Update', input), () => {
      const before = structuredClone(table.get(input.Key.PK, input.Key.SK));
      const row = table.doUpdate(input);
      if (input.ReturnValues === 'ALL_OLD') return { Attributes: before };
      return input.ReturnValues === 'ALL_NEW' || input.ReturnValues === 'UPDATED_NEW'
        ? { Attributes: structuredClone(row) }
        : {};
    }),
  );
  ddb.on(DeleteCommand).callsFake((input: any) =>
    run(cmd('Delete', input), () => {
      table.doDelete(input);
      return {};
    }),
  );
  ddb.on(TransactWriteCommand).callsFake((input: any) =>
    run(cmd('Transact', input), () => {
      table.transact(input.TransactItems);
      return {};
    }),
  );
  ddb.on(BatchWriteCommand).callsFake((input: any) =>
    run(cmd('BatchWrite', input), () => {
      const unprocessed: Record<string, unknown[]> = {};
      for (const [name, requests] of Object.entries(input.RequestItems as Record<string, any[]>)) {
        for (const r of requests) {
          if (throttleRng !== undefined && shouldThrottle()) {
            (unprocessed[name] ??= []).push(r);
            continue;
          }
          if (r.PutRequest !== undefined) table.put(r.PutRequest.Item);
          else if (r.DeleteRequest !== undefined) {
            table.rows.delete(MemTable.key(r.DeleteRequest.Key.PK, r.DeleteRequest.Key.SK));
          }
        }
      }
      return Object.keys(unprocessed).length > 0 ? { UnprocessedItems: unprocessed } : {};
    }),
  );
  ddb
    .on(QueryCommand)
    .callsFake((input: any) => run(cmd('Query', input), () => table.query(input)));

  // --- S3 -------------------------------------------------------------------
  const noSuchKey = (): Error =>
    Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' });
  s3mock.on(GetObjectCommand).callsFake((input: any) =>
    run(cmd('S3Get', input), () => {
      const obj = s3.objects.get(input.Key);
      if (obj === undefined || (input.VersionId !== undefined && obj.versionId !== input.VersionId))
        throw noSuchKey();
      return {
        Body: sdkStreamMixin(Readable.from([obj.body])),
        VersionId: obj.versionId,
        ContentType: obj.contentType,
      };
    }),
  );
  s3mock.on(HeadObjectCommand).callsFake((input: any) =>
    run(cmd('S3Head', input), () => {
      const obj = s3.objects.get(input.Key);
      if (obj === undefined) throw Object.assign(new Error('NotFound'), { name: 'NotFound' });
      return { ContentLength: obj.body.length, VersionId: obj.versionId };
    }),
  );
  s3mock.on(PutObjectCommand).callsFake((input: any) =>
    run(cmd('S3Put', input), () => {
      // The scan gate: processed objects are only written with the clean tag.
      if (
        (input.Key.startsWith('vault/') || input.Key.startsWith('imports/')) &&
        input.Tagging !== 'scan-status=clean'
      ) {
        throw Object.assign(new Error('Access Denied'), { name: 'AccessDenied' });
      }
      const versionId = s3.put(input.Key, input.Body as Buffer, {
        tagging: input.Tagging,
        contentType: input.ContentType,
      });
      return { VersionId: versionId };
    }),
  );
  s3mock.on(DeleteObjectCommand).callsFake((input: any) =>
    run(cmd('S3Delete', input), () => {
      const obj = s3.objects.get(input.Key);
      if (input.VersionId === undefined) s3.objects.delete(input.Key);
      else {
        s3.deletedVersions.push(input.VersionId);
        if (obj?.versionId === input.VersionId) s3.objects.delete(input.Key);
      }
      return {};
    }),
  );
  s3mock.on(DeleteObjectsCommand).callsFake((input: any) =>
    run(cmd('S3DeleteMany', input), () => {
      for (const o of input.Delete.Objects as { Key: string }[]) s3.objects.delete(o.Key);
      return {};
    }),
  );
  s3mock.on(ListObjectsV2Command).callsFake((input: any) =>
    run(cmd('S3List', input), () => ({
      Contents: s3
        .keys(input.Prefix ?? '')
        .map((Key) => ({ Key, Size: s3.objects.get(Key)!.body.length })),
      IsTruncated: false,
    })),
  );

  // --- Lambda invokers (recorded) and clocks ----------------------------------------
  setImportWorkerInvoker((event) => {
    if (world.failWorkerInvoke !== undefined && world.failWorkerInvoke.times > 0) {
      world.failWorkerInvoke.times -= 1;
      return Promise.reject(
        Object.assign(new Error('invoke failed'), { name: 'TooManyRequestsException' }),
      );
    }
    world.workerInvocations.push({ ...event });
    return Promise.resolve();
  });
  setOriginalsInvoker((event) => {
    if (world.failOriginalsInvoke !== undefined && world.failOriginalsInvoke.times > 0) {
      world.failOriginalsInvoke.times -= 1;
      return Promise.reject(
        Object.assign(new Error('invoke failed'), { name: 'TooManyRequestsException' }),
      );
    }
    world.originalsInvocations.push({ ...event });
    return Promise.resolve();
  });
  const now = (): Date => clock.now;
  setImportsClock(now);
  setDocumentsClock(now);
  setImportsDeps({ now });
  setVaultDeps({ now, sleep: () => Promise.resolve(), random: () => 0 });
  setOriginalsDeps({ now, sleep: () => Promise.resolve(), random: () => 0 });
  setWorkerDeps({
    now,
    sleep: () => Promise.resolve(),
    random: () => 0,
    readPage: (key) => readPageFrom(s3, key),
    env: { APP_ENV: 'dev' },
  });
  setDefaultProfileReader(() =>
    Promise.resolve({
      status: 'active',
      tokensValidAfter: '1970-01-01T00:00:00.000Z',
      consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
    }),
  );
  setDefaultRateLimitDeps(() => ({
    client: { send: () => Promise.resolve({ Attributes: { count: 1 } }) } as never,
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  return world;
}

const readPageFrom = (s3: ImportsS3, key: string): Promise<Uint8Array> => {
  const obj = s3.objects.get(key);
  return obj === undefined
    ? Promise.reject(Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' }))
    : Promise.resolve(new Uint8Array(obj.body));
};

/** Restores the module clocks and hooks; call in `afterEach`. */
export function disposeWorld(): void {
  vi.useRealTimers();
  setImportsClock(undefined);
  setDocumentsClock(undefined);
  setImportsDeps();
  setVaultDeps({});
  setOriginalsDeps();
  setWorkerDeps();
  setImportWorkerInvoker();
  setOriginalsInvoker();
  setConfirmBudgetMs();
}

// ---------------------------------------------------------------------------
// Matchers for hooks and crash rules
// ---------------------------------------------------------------------------

const txItems = (c: Cmd): any[] =>
  c.kind === 'Transact' ? ((c.input as any).TransactItems as any[]) : [];

/** An `Update` of the import `META` whose expression sets `status` to `value` (worker finalise, confirm, discard...). */
export const setsImportStatus =
  (value: string) =>
  (c: Cmd): boolean => {
    const inputs = c.kind === 'Update' ? [c.input as any] : txItems(c).map((t) => t.Update);
    return inputs.some(
      (u) =>
        u?.Key?.SK === 'META' &&
        String(u.Key.PK).startsWith('IMPORT#') &&
        Object.values((u.ExpressionAttributeValues ?? {}) as Record<string, unknown>).includes(
          value,
        ) &&
        String(u.UpdateExpression).includes('status'),
    );
  };

/** The first `Put` of a `PAGE#` item (the extraction checkpoint). */
export const putsPage = (c: Cmd): boolean =>
  c.kind === 'Put' && String((c.input as any).Item?.SK).startsWith('PAGE#');

/** The `TransactWriteItems` of the quota reservation (`AiQuotaUsage`). */
export const touchesQuota = (c: Cmd): boolean =>
  txItems(c).some((t) => String((t.Update ?? t.Put)?.Key?.SK ?? '').startsWith('AIQUOTA#'));

// ---------------------------------------------------------------------------
// Seeds
// ---------------------------------------------------------------------------

export const seedProfile = (world: World, over: Row = {}, sub = SUB): void =>
  world.table.put({
    PK: `USER#${sub}`,
    SK: 'PROFILE',
    timeZone: 'Europe/Paris',
    homeCountry: 'FR',
    language: 'en',
    consents: { disc2: { seq: 1, at: '2026-12-01T10:00:00.000Z' } },
    ...over,
  });

export const seedPet = (world: World, petId: string, over: Row = {}, sub = SUB): void =>
  world.table.put({
    PK: `PET#${petId}`,
    SK: 'META',
    entityType: 'Pet',
    GSI1PK: `USER#${sub}`,
    GSI1SK: `PET#active#${petId}`,
    ownerId: sub,
    status: 'active',
    name: petId === PET ? 'Rex' : 'Mina',
    species: 'dog',
    frenchCategory: 'cat2',
    weightCount: 0,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    version: 3,
    ...over,
  });

/** A world with the owner profile (DISC-2 accepted) and the pet "Rex". */
export function seedBasics(world: World): void {
  seedProfile(world);
  seedPet(world, PET);
}

// ---------------------------------------------------------------------------
// HTTP driver (the real platform chain, router and handlers)
// ---------------------------------------------------------------------------

export interface ApiResult {
  statusCode: number;
  headers: Record<string, unknown>;
  body: any;
  raw: string;
}

let idemSeq = 0;
export const nextKey = (): string => `scn-key-${String(++idemSeq).padStart(10, '0')}`;

export interface CallOptions {
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  sub?: string;
}

/** One request through `api-imports` (`withPlatform(httpRouter(...))`). */
export async function api(
  method: string,
  path: string,
  opts: CallOptions = {},
): Promise<ApiResult> {
  const claims: Claims = accessClaims(opts.sub === undefined ? {} : { sub: opts.sub });
  const res = asStructured(
    await (apiHandler as unknown as (e: never, c: never) => Promise<unknown>)(
      jwtEvent({
        method,
        path,
        headers: opts.headers ?? {},
        claims,
        ...(opts.query !== undefined && { queryStringParameters: opts.query }),
        ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
      }) as never,
      lambdaContext() as never,
    ),
  );
  const raw = typeof (res as any).body === 'string' ? ((res as any).body as string) : '';
  return {
    statusCode: Number((res as any).statusCode),
    headers: ((res as any).headers ?? {}) as Record<string, unknown>,
    body: raw === '' ? undefined : (JSON.parse(raw) as unknown),
    raw,
  };
}

/** Same as `api`, retried like the web client on a 5xx (throttled table). */
export async function apiRetrying(
  method: string,
  path: string,
  opts: CallOptions = {},
  tries = 8,
): Promise<ApiResult> {
  let last!: ApiResult;
  for (let i = 0; i < tries; i += 1) {
    last = await api(method, path, opts);
    if (last.statusCode < 500) return last;
  }
  return last;
}

export const idem = (key = nextKey()): Record<string, string> => ({ 'idempotency-key': key });
export const ifMatch = (version: number): Record<string, string> => ({
  'if-match': `"v${String(version)}"`,
});

// ---------------------------------------------------------------------------
// Pipeline drivers
// ---------------------------------------------------------------------------

export interface CreatedImport {
  importId: string;
  fileIds: string[];
  files: FixtureFile[];
  uploads: {
    fileId: string;
    index: number;
    upload: { url: string; fields: Record<string, string> };
  }[];
  view: any;
}

export type ImportTarget = { kind: 'pet'; petId: string } | { kind: 'new_pet' };

/** `POST /v1/imports` for the given fixtures (201). */
export async function createImport(
  files: readonly FixtureFile[],
  target: ImportTarget = { kind: 'pet', petId: PET },
  opts: { key?: string; sub?: string; vaultDocIds?: string[]; estimatedPages?: number[] } = {},
): Promise<CreatedImport> {
  const res = await apiRetrying('POST', '/v1/imports', {
    body: {
      target,
      ...(files.length > 0 && {
        files: files.map((f, i) => ({
          mime: f.mime,
          sizeBytes: f.bytes.length,
          label: f.name,
          ...(opts.estimatedPages?.[i] !== undefined && { estimatedPages: opts.estimatedPages[i] }),
        })),
      }),
      ...(opts.vaultDocIds !== undefined && { vaultDocIds: opts.vaultDocIds }),
    },
    headers: idem(opts.key),
    ...(opts.sub !== undefined && { sub: opts.sub }),
  });
  if (res.statusCode !== 201 && res.statusCode !== 200) {
    throw new Error(`create failed: ${String(res.statusCode)} ${res.raw}`);
  }
  const body = res.body as {
    import: { importId: string; files: { fileId: string }[] };
    uploads: CreatedImport['uploads'];
  };
  return {
    importId: body.import.importId,
    fileIds: body.import.files.map((f) => f.fileId),
    files: [...files],
    uploads: body.uploads,
    view: body.import,
  };
}

/** The browser POST to the staging key; returns the new object version. */
export function uploadFile(
  world: World,
  sub: string,
  created: CreatedImport,
  index: number,
  bytes?: Buffer,
): string {
  const key = s3Keys.importStaging(sub, created.importId, created.fileIds[index]!);
  return world.s3.put(key, bytes ?? created.files[index]!.bytes, {
    contentType: created.files[index]!.mime,
  });
}

/** The `ScanCompleted` event of an import staging object. */
export const scanEvent = (
  sub: string,
  importId: string,
  fileId: string,
  versionId: string | undefined,
  status: 'clean' | 'infected' | 'error' = 'clean',
  signature = 'Test-Signature',
): unknown => ({
  source: 'truffe.av',
  'detail-type': 'ScanCompleted',
  detail: {
    env: 'dev',
    bucket: BUCKET,
    key: s3Keys.importStaging(sub, importId, fileId),
    ...(versionId === undefined ? {} : { versionId }),
    status,
    ...(status === 'clean' ? {} : { signature }),
    engine: 'clamav-1.4.2',
    dbVersion: 'daily-27000',
    scannedAt: START.toISOString(),
  },
});

export const deliverScan = (event: unknown): ReturnType<typeof docProcessorHandler> =>
  docProcessorHandler(event);

/** Uploads every file, delivers the clean scan events (the preparation branch) and returns the outcomes. */
export async function uploadAndScan(
  world: World,
  created: CreatedImport,
  sub = SUB,
): Promise<unknown[]> {
  const out: unknown[] = [];
  for (let i = 0; i < created.fileIds.length; i += 1) {
    const versionId = uploadFile(world, sub, created, i);
    out.push(await deliverScan(scanEvent(sub, created.importId, created.fileIds[i]!, versionId)));
  }
  return out;
}

/** `POST /v1/imports/{id}/submit` (200). */
export async function submit(importId: string, opts: { sub?: string } = {}): Promise<ApiResult> {
  return apiRetrying('POST', `/v1/imports/${importId}/submit`, { headers: idem(), ...opts });
}

export const getView = async (importId: string, opts: { sub?: string } = {}): Promise<any> =>
  (await apiRetrying('GET', `/v1/imports/${importId}`, opts)).body;

/** The deterministic fake extractor over the committed fixtures, or over `fixtures` when given. */
export const fakeExtractor = (fixtures?: FixtureSet): FakePageExtractor =>
  new FakePageExtractor(fixtures);

export interface RunOptions {
  extractor?: PageExtractor;
  requestId?: string;
  remainingMs?: () => number;
  env?: NodeJS.ProcessEnv;
}

let requestSeq = 0;

/** One worker invocation (the oldest recorded one when `event` is not given), like Lambda would deliver it. */
export async function runWorker(
  world: World,
  event?: ImportWorkerEvent,
  opts: RunOptions = {},
): Promise<Awaited<ReturnType<typeof workerHandler>>> {
  const e = event ?? world.workerInvocations.shift();
  if (e === undefined) throw new Error('no worker invocation recorded');
  setWorkerDeps({
    now: () => world.clock.now,
    sleep: () => Promise.resolve(),
    random: () => 0,
    readPage: (key) => readPageFrom(world.s3, key),
    env: { APP_ENV: 'dev', ...opts.env },
    ...(opts.extractor !== undefined && { extractor: opts.extractor }),
    ...(opts.remainingMs !== undefined && { remainingMs: opts.remainingMs }),
  });
  const requestId = opts.requestId ?? `req-${String((requestSeq += 1))}`;
  return workerHandler(e, {
    awsRequestId: requestId,
    getRemainingTimeInMillis: opts.remainingMs ?? (() => 900_000),
  });
}

/**
 * Lambda's asynchronous retry: a run that throws is invoked again with the same event and the same request id, at most
 * twice more. Returns the result of the first run that does not throw.
 */
export async function runWorkerWithRetries(
  world: World,
  event?: ImportWorkerEvent,
  opts: RunOptions = {},
): Promise<Awaited<ReturnType<typeof workerHandler>>> {
  const e = event ?? world.workerInvocations.shift();
  if (e === undefined) throw new Error('no worker invocation recorded');
  const requestId = opts.requestId ?? `req-${String((requestSeq += 1))}`;
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await runWorker(world, e, { ...opts, requestId });
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

// ---------------------------------------------------------------------------
// Observers
// ---------------------------------------------------------------------------

export const meta = (world: World, importId: string): Row | undefined =>
  world.table.get(`IMPORT#${importId}`, 'META');
export const importItems = (world: World, importId: string, prefix?: string): Row[] =>
  world.table
    .all(prefix, `IMPORT#${importId}`)
    .sort((a, b) => String(a.SK).localeCompare(String(b.SK)));
export const proposals = (world: World, importId: string): Row[] =>
  importItems(world, importId, 'PROP#');
export const reminderProposals = (world: World, importId: string): Row[] =>
  importItems(world, importId, 'RPROP#');
export const pageResults = (world: World, importId: string): Row[] =>
  importItems(world, importId, 'PAGE#');

/** Counters of the monthly quota (`AiQuotaUsage`) of `sub` for `month`, or zeros. */
export function quotaOf(
  world: World,
  month = '2026-12',
  sub = SUB,
): { importsCounted: number; importsCommitted: number; pages: number } {
  const k = keys.aiQuotaUsage(sub, month);
  const row = world.table.get(k.PK, k.SK);
  return {
    importsCounted: Number(row?.importsCounted ?? 0),
    importsCommitted: Number(row?.importsCommitted ?? 0),
    pages: Number(row?.pages ?? 0),
  };
}

export const notifications = (world: World, sub = SUB): Row[] =>
  world.table.all('NOTIF#', `USER#${sub}`);

/** All rows of the table outside the `IMPORT#` partition, as a snapshot (stable key order). */
export const snapshotOutsideImports = (world: World): Record<string, string> =>
  Object.fromEntries(
    [...world.table.rows.entries()]
      .filter(([, r]) => !String(r.PK).startsWith('IMPORT#'))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, r]) => [k, JSON.stringify(r)]),
  );

// ---------------------------------------------------------------------------
// Review and confirm drivers
// ---------------------------------------------------------------------------

export const reviewOf = async (importId: string, opts: { sub?: string } = {}): Promise<any> => {
  const res = await apiRetrying('GET', `/v1/imports/${importId}/review`, opts);
  if (res.statusCode !== 200)
    throw new Error(`review failed: ${String(res.statusCode)} ${res.raw}`);
  return res.body;
};

/** Acknowledges every flagged field of every undecided proposal, then `accept-remaining`. Returns the last response. */
export async function acceptAll(importId: string, opts: { sub?: string } = {}): Promise<ApiResult> {
  const review = await reviewOf(importId, opts);
  for (const p of review.proposals as any[]) {
    const pending = Object.entries(p.fields as Record<string, any>)
      .filter(([, f]) => f.requiresAck === true && f.acknowledged !== true)
      .map(([name]) => name);
    if (pending.length === 0) continue;
    const res = await apiRetrying(
      'PATCH',
      `/v1/imports/${importId}/proposals/${String(p.proposalId)}`,
      {
        body: { acknowledge: pending },
        headers: ifMatch(Number(p.version)),
        ...opts,
      },
    );
    if (res.statusCode !== 200)
      throw new Error(`acknowledge failed: ${String(res.statusCode)} ${res.raw}`);
  }
  const view = await getView(importId, opts);
  return apiRetrying('POST', `/v1/imports/${importId}/accept-remaining`, {
    headers: { ...idem(), ...ifMatch(Number(view.version)) },
    ...opts,
  });
}

/** `POST /confirm` until 200 (202 = keep posting, at most `max` times). */
export async function confirmUntilDone(
  importId: string,
  opts: { sub?: string; keepOriginals?: boolean; max?: number } = {},
): Promise<ApiResult & { posts: number }> {
  let last!: ApiResult;
  let posts = 0;
  for (; posts < (opts.max ?? 40);) {
    posts += 1;
    last = await apiRetrying('POST', `/v1/imports/${importId}/confirm`, {
      body: {
        disc3: true,
        ...(opts.keepOriginals !== undefined && { keepOriginals: opts.keepOriginals }),
      },
      headers: idem(),
      ...(opts.sub !== undefined && { sub: opts.sub }),
    });
    if (last.statusCode !== 202) break;
  }
  return { ...last, posts };
}

// ---------------------------------------------------------------------------
// Extractors (never Bedrock) and the originals job
// ---------------------------------------------------------------------------

export interface CountingExtractor extends PageExtractor {
  calls: { sha: string; page: number }[];
}

/** Wraps an extractor: records every call and lets `behave` fail or delay a call (per sha, page and call number). */
export function countingExtractor(
  inner: PageExtractor,
  behave?: (call: { sha: string; page: number; n: number }) => Promise<void> | void,
): CountingExtractor {
  const calls: { sha: string; page: number }[] = [];
  const perKey = new Map<string, number>();
  return {
    processor: inner.processor,
    calls,
    async extractPage(input, context) {
      const { sourceSha256: sha, page } = input.pageRef;
      calls.push({ sha, page });
      const key = `${sha}#${String(page)}`;
      const n = (perKey.get(key) ?? 0) + 1;
      perKey.set(key, n);
      await behave?.({ sha, page, n });
      return inner.extractPage(input, context);
    },
  };
}

/** The originals job of `doc-processor`, as the asynchronous invoke delivers it. */
export const runOriginals = (importId: string, sub = SUB): ReturnType<typeof docProcessorHandler> =>
  docProcessorHandler({ kind: 'import-originals', sub, importId });

/** An `available` vault document with `pages` page renditions (a vault source of an import). */
export function seedVaultDoc(world: World, docId: string, pages = 1, sub = SUB): void {
  world.table.put({
    ...keys.document(sub, docId),
    entityType: 'Document',
    ownerId: sub,
    docId,
    title: 'Vault ZEBRAVAULT',
    docType: 'vaccination_record',
    petIds: [PET],
    status: 'available',
    mime: 'image/png',
    sizeBytes: 1000,
    pages,
    pageSizes: Array.from({ length: pages }, () => [800, 1100]),
    linkCount: 0,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    version: 1,
  });
  for (let n = 1; n <= pages; n += 1) {
    world.s3.put(documentS3Keys.page(sub, docId, n), Buffer.from([1, 2, 3, n]), {
      tagging: 'scan-status=clean',
      contentType: 'image/webp',
    });
  }
}

/** create -> upload -> scan -> submit -> worker (fake extractor): the import in review. */
export async function importToReview(
  world: World,
  names: readonly FixtureName[],
  opts: { target?: ImportTarget; key?: string; extractor?: PageExtractor; sub?: string } = {},
): Promise<CreatedImport> {
  const created = await createImport(
    names.map(fixtureFile),
    opts.target ?? { kind: 'pet', petId: PET },
    {
      ...(opts.key !== undefined && { key: opts.key }),
      ...(opts.sub !== undefined && { sub: opts.sub }),
    },
  );
  await uploadAndScan(world, created, opts.sub ?? SUB);
  const sub = await submit(created.importId, opts.sub === undefined ? {} : { sub: opts.sub });
  if (sub.statusCode !== 200)
    throw new Error(`submit failed: ${String(sub.statusCode)} ${sub.raw}`);
  await runWorker(world, undefined, { extractor: opts.extractor ?? fakeExtractor() });
  return created;
}

/** Lambda's asynchronous retry for a handler that throws (EventBridge target / async invoke: two more attempts). */
export async function withLambdaRetries<T>(run: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await run();
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

/** The scan event delivered with Lambda's retries (1 minute, then 2 minutes later, like the asynchronous retry). */
export async function deliverScanRetrying(
  world: World,
  event: unknown,
): Promise<Awaited<ReturnType<typeof docProcessorHandler>>> {
  let last: unknown;
  for (let i = 0; i < 3; i += 1) {
    try {
      return await docProcessorHandler(event);
    } catch (error) {
      last = error;
      world.clock.advance(60_000 * (i + 1));
    }
  }
  throw last;
}
