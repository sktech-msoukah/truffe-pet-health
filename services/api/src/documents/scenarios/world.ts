// Test fixture (not a test file) of the 006 depth suite T026: the REAL documents domain (upload request, doc-processor vault
// branch, links, delete, pet purge unit), the record delete and the contacts services over ONE in-memory table and ONE
// in-memory documents bucket. Only AWS is faked: DynamoDB (an evaluator of the condition and update expressions the code
// uses, transactions included, with the `ReturnValuesOnConditionCheckFailure` rule of the real service), S3 (versioned
// staging objects, tagged vault puts, the scan gate) and the injected clocks.
// Interleavings: `jitter(seed)` delays every command by a seeded number of microtask ticks (so concurrent chains interleave
// differently per seed), `before(match, run)` runs an action just before a matching command, and `crashAt(n, when)` makes the
// n-th mutating command of the world (DynamoDB write or S3 write/delete) fail before or after its effect.
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import { marshall } from '@aws-sdk/util-dynamodb';
import { sdkStreamMixin } from '@smithy/util-stream';
import { UploadRequestSchema, type UploadResponse } from '@truffe-pet-health/shared/api/documents';
import { documentS3Keys, keys } from '@truffe-pet-health/shared/model/keys';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { Readable } from 'node:stream';
import { handler as docProcessorHandler } from '../../doc-processor/handler.ts';
import { setVaultDeps } from '../../doc-processor/vault.ts';
import { setTransactSleep } from '../../pets/common.ts';
import { resetAppLimitsCache } from '../../platform/app-config.ts';
import { resetDocClient } from '../../platform/ddb.ts';
import { idFromKey } from '../../platform/deterministic-id.ts';
import { PET_ID, PET_ID_2, SUB } from '../../pets/test-helpers.ts';
import { setDocumentsClock } from '../clock.ts';
import { resetDocumentsS3 } from '../storage.ts';
import { buildPetDocumentLinkItem } from '../repository.ts';
import { requestUploads } from '../uploads.ts';

export { PET_ID as PET, PET_ID_2 as PET2, SUB };
export const BUCKET = 'truffe-pet-health-dev-documents-123456789012';
export const OTHER_SUB = '0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d';
export const START = new Date('2026-12-26T09:00:00.000Z');

export type Row = Record<string, unknown>;
type Names = Record<string, string> | undefined;
type Values = Record<string, unknown> | undefined;

// ---------------------------------------------------------------------------
// Expression evaluator (the subset the code under test uses)
// ---------------------------------------------------------------------------

const TOKEN = /\s*(<>|<=|>=|=|<|>|\(|\)|,|[#:]?[A-Za-z_][A-Za-z0-9_]*|-?\d+)/y;

function tokenize(expr: string): string[] {
  const out: string[] = [];
  TOKEN.lastIndex = 0;
  for (;;) {
    if (expr.slice(TOKEN.lastIndex).trim() === '') return out;
    const m = TOKEN.exec(expr);
    if (m === null) throw new Error(`MemTable: cannot tokenise "${expr}" at ${TOKEN.lastIndex}`);
    out.push(m[1]!);
  }
}

const sizeOf = (v: unknown): number | undefined => {
  if (Array.isArray(v) || typeof v === 'string') return v.length;
  if (v instanceof Set) return v.size;
  if (typeof v === 'object' && v !== null) return Object.keys(v).length;
  return undefined;
};

const compare = (left: unknown, op: string, right: unknown): boolean => {
  if (op === '=') return left === right;
  if (op === '<>') return left !== right;
  if (left === undefined || right === undefined || typeof left !== typeof right) return false;
  const l = left as number | string;
  const r = right as number | string;
  switch (op) {
    case '<':
      return l < r;
    case '<=':
      return l <= r;
    case '>':
      return l > r;
    case '>=':
      return l >= r;
    default:
      throw new Error(`MemTable: unsupported operator ${op}`);
  }
};

/** Evaluates a condition or filter expression against `row` (undefined = the item does not exist). */
export function holds(
  expr: string | undefined,
  row: Row | undefined,
  names: Names,
  values: Values,
): boolean {
  if (expr === undefined) return true;
  const t = tokenize(expr);
  let i = 0;
  const attr = (tok: string): unknown => row?.[tok.startsWith('#') ? (names?.[tok] ?? tok) : tok];
  const operand = (): unknown => {
    const tok = t[i++]!;
    if (tok === 'size' && t[i] === '(') {
      i += 1;
      const v = attr(t[i++]!);
      i += 1;
      return sizeOf(v);
    }
    if (tok.startsWith(':')) return values?.[tok];
    if (/^-?\d+$/.test(tok)) return Number(tok);
    return attr(tok);
  };
  let or: () => boolean = () => false;
  const primary = (): boolean => {
    const tok = t[i]!;
    if (tok === '(') {
      i += 1;
      const v = or();
      i += 1;
      return v;
    }
    if (tok === 'attribute_exists' || tok === 'attribute_not_exists') {
      i += 2;
      const v = attr(t[i++]!);
      i += 1;
      return tok === 'attribute_exists' ? v !== undefined : v === undefined;
    }
    if (tok === 'contains' || tok === 'begins_with') {
      i += 2;
      const a = operand();
      i += 1;
      const b = operand();
      i += 1;
      if (tok === 'begins_with') return typeof a === 'string' && a.startsWith(String(b));
      if (Array.isArray(a)) return a.includes(b);
      if (typeof a === 'string') return a.includes(String(b));
      return a instanceof Set && a.has(b);
    }
    const left = operand();
    const op = t[i++]!;
    if (op === 'IN') {
      i += 1;
      const list: unknown[] = [];
      while (t[i] !== ')') {
        list.push(operand());
        if (t[i] === ',') i += 1;
      }
      i += 1;
      return list.includes(left);
    }
    if (op === 'BETWEEN') {
      const lo = operand();
      i += 1;
      const hi = operand();
      return compare(left, '>=', lo) && compare(left, '<=', hi);
    }
    return compare(left, op, operand());
  };
  const not = (): boolean => {
    if (t[i] === 'NOT') {
      i += 1;
      return !not();
    }
    return primary();
  };
  const and = (): boolean => {
    let v = not();
    while (t[i] === 'AND') {
      i += 1;
      v = not() && v;
    }
    return v;
  };
  or = (): boolean => {
    let v = and();
    while (t[i] === 'OR') {
      i += 1;
      v = and() || v;
    }
    return v;
  };
  const result = or();
  if (i < t.length) throw new Error(`MemTable: trailing tokens in "${expr}"`);
  return result;
}

const splitTop = (body: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim() !== '') out.push(cur.trim());
  return out;
};

/** Applies SET / REMOVE / ADD to `row`. */
function applyUpdate(row: Row, expr: string, names: Names, values: Values): void {
  const res = (t: string): string => (t.startsWith('#') ? (names?.[t] ?? t) : t);
  const val = (t: string): unknown =>
    t.startsWith(':') ? structuredClone(values?.[t]) : row[res(t)];
  const parts = expr
    .split(/\b(SET|REMOVE|ADD|DELETE)\b/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (let p = 0; p < parts.length; p += 2) {
    const kw = parts[p]!;
    for (const item of splitTop(parts[p + 1] ?? '')) {
      if (kw === 'REMOVE') {
        delete row[res(item)];
      } else if (kw === 'ADD') {
        const [attr, v] = item.split(/\s+/) as [string, string];
        row[res(attr)] = ((row[res(attr)] as number | undefined) ?? 0) + Number(values?.[v]);
      } else if (kw === 'SET') {
        const eq = item.indexOf(' = ');
        const lhs = res(item.slice(0, eq).trim());
        const rhs = item.slice(eq + 3).trim();
        let m = /^if_not_exists\(\s*(\S+?)\s*,\s*(\S+?)\s*\)$/.exec(rhs);
        if (m) {
          row[lhs] = row[res(m[1]!)] ?? val(m[2]!);
          continue;
        }
        m = /^list_append\(\s*(\S+?)\s*,\s*(\S+?)\s*\)$/.exec(rhs);
        if (m) {
          row[lhs] = [
            ...((val(m[1]!) as unknown[] | undefined) ?? []),
            ...(val(m[2]!) as unknown[]),
          ];
          continue;
        }
        m = /^(\S+) ([+-]) (\S+)$/.exec(rhs);
        if (m) {
          const a = Number(val(m[1]!) ?? 0);
          const b = Number(val(m[3]!));
          row[lhs] = m[2] === '+' ? a + b : a - b;
          continue;
        }
        row[lhs] = val(rhs);
      } else throw new Error(`MemTable: unsupported update clause ${kw}`);
    }
  }
}

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

interface CondInput {
  ConditionExpression?: string;
  ExpressionAttributeNames?: Names;
  ExpressionAttributeValues?: Values;
  ReturnValuesOnConditionCheckFailure?: string;
}
interface WriteInput extends CondInput {
  Key?: { PK: string; SK: string };
  Item?: Row;
  UpdateExpression?: string;
}
interface TransactItem {
  Put?: WriteInput;
  Update?: WriteInput;
  Delete?: WriteInput;
  ConditionCheck?: WriteInput;
}

const wire = (row: Row): unknown =>
  marshall(row, { removeUndefinedValues: true, convertClassInstanceToMap: true });

const indexAttrs = (index: string | undefined): [string, string] =>
  index === 'LSI1' ? ['PK', 'LSI1SK'] : index === 'GSI1' ? ['GSI1PK', 'GSI1SK'] : ['PK', 'SK'];

const project = (row: Row, expr: string | undefined, names: Names): Row => {
  if (expr === undefined) return structuredClone(row);
  const out: Row = {};
  for (const ref of expr.split(',').map((s) => s.trim())) {
    const attr = ref.startsWith('#') ? (names?.[ref] ?? ref) : ref;
    if (row[attr] !== undefined) out[attr] = structuredClone(row[attr]);
  }
  return out;
};

export class MemTable {
  readonly rows = new Map<string, Row>();
  /** When set, GSI1 queries answer from this snapshot (an index that lags behind the table). */
  frozenGsi: Row[] | undefined;

  static key = (pk: string, sk: string): string => `${pk}|${sk}`;

  get(pk: string, sk: string): Row | undefined {
    return this.rows.get(MemTable.key(pk, sk));
  }
  put(row: Row): void {
    this.rows.set(MemTable.key(String(row.PK), String(row.SK)), structuredClone(row));
  }
  all(skPrefix?: string, pk?: string): Row[] {
    return [...this.rows.values()].filter(
      (r) =>
        (skPrefix === undefined || String(r.SK).startsWith(skPrefix)) &&
        (pk === undefined || r.PK === pk),
    );
  }
  freezeGsi(): void {
    this.frozenGsi = structuredClone([...this.rows.values()]);
  }
  thawGsi(): void {
    this.frozenGsi = undefined;
  }

  private failure(input: CondInput, existing: Row | undefined): Error {
    return Object.assign(new Error('The conditional request failed'), {
      name: 'ConditionalCheckFailedException',
      ...(input.ReturnValuesOnConditionCheckFailure === 'ALL_OLD' && existing !== undefined
        ? { Item: wire(existing) }
        : {}),
    });
  }

  private pass(input: CondInput, existing: Row | undefined): boolean {
    return holds(
      input.ConditionExpression,
      existing,
      input.ExpressionAttributeNames,
      input.ExpressionAttributeValues,
    );
  }

  doPut(input: WriteInput): void {
    const item = input.Item!;
    const existing = this.get(String(item.PK), String(item.SK));
    if (!this.pass(input, existing)) throw this.failure(input, existing);
    this.put(item);
  }

  doUpdate(input: WriteInput): Row {
    const { PK, SK } = input.Key!;
    const existing = this.get(PK, SK);
    if (!this.pass(input, existing)) throw this.failure(input, existing);
    return this.applyUpdate(input, existing);
  }

  private applyUpdate(input: WriteInput, existing: Row | undefined): Row {
    const { PK, SK } = input.Key!;
    const row: Row = structuredClone(existing ?? { PK, SK });
    applyUpdate(
      row,
      input.UpdateExpression!,
      input.ExpressionAttributeNames,
      input.ExpressionAttributeValues,
    );
    this.put(row);
    return row;
  }

  doDelete(input: WriteInput): void {
    const { PK, SK } = input.Key!;
    const existing = this.get(PK, SK);
    if (!this.pass(input, existing)) throw this.failure(input, existing);
    this.rows.delete(MemTable.key(PK, SK));
  }

  /** All conditions are evaluated against the state before the transaction; one failure cancels everything. */
  transact(items: readonly TransactItem[]): void {
    const reasons: Row[] = [];
    let failed = false;
    const targets = items.map((t) => {
      const input = (t.Put ?? t.Update ?? t.Delete ?? t.ConditionCheck)!;
      const key = input.Key ?? { PK: String(input.Item!.PK), SK: String(input.Item!.SK) };
      return { input, existing: this.get(key.PK, key.SK) };
    });
    for (const { input, existing } of targets) {
      if (this.pass(input, existing)) {
        reasons.push({ Code: 'None' });
        continue;
      }
      failed = true;
      reasons.push({
        Code: 'ConditionalCheckFailed',
        ...(input.ReturnValuesOnConditionCheckFailure === 'ALL_OLD' && existing !== undefined
          ? { Item: wire(existing) }
          : {}),
      });
    }
    if (failed) {
      throw Object.assign(new Error('Transaction cancelled'), {
        name: 'TransactionCanceledException',
        CancellationReasons: reasons,
      });
    }
    items.forEach((t, n) => {
      const { existing } = targets[n]!;
      if (t.Put !== undefined) this.put(t.Put.Item!);
      else if (t.Update !== undefined) this.applyUpdate(t.Update, existing);
      else if (t.Delete !== undefined) {
        this.rows.delete(MemTable.key(t.Delete.Key!.PK, t.Delete.Key!.SK));
      }
    });
  }

  query(input: {
    IndexName?: string;
    KeyConditionExpression: string;
    FilterExpression?: string;
    ProjectionExpression?: string;
    ExpressionAttributeNames?: Names;
    ExpressionAttributeValues: Record<string, unknown>;
    ScanIndexForward?: boolean;
    Limit?: number;
    ExclusiveStartKey?: Record<string, unknown>;
    Select?: string;
  }): { Items?: Row[]; Count?: number; LastEvaluatedKey?: Record<string, unknown> } {
    const [pkAttr, skAttr] = indexAttrs(input.IndexName);
    const v = input.ExpressionAttributeValues;
    const source =
      input.IndexName === 'GSI1' && this.frozenGsi !== undefined
        ? this.frozenGsi
        : [...this.rows.values()];
    const prefix = (v[':prefix'] ?? v[':p'] ?? v[':u']) as string | undefined;
    const between = input.KeyConditionExpression.includes('BETWEEN');
    const tuple = (r: Row): string =>
      `${String(r[skAttr])}\u0000${String(r.PK)}\u0000${String(r.SK)}`;
    let rows = source
      .filter((r) => r[pkAttr] === v[':pk'] && typeof r[skAttr] === 'string')
      .filter((r) => {
        const sk = String(r[skAttr]);
        if (between) return sk >= String(v[':lo']) && sk <= String(v[':hi']);
        return prefix === undefined || sk.startsWith(prefix);
      })
      .sort((a, b) => (tuple(a) < tuple(b) ? -1 : 1));
    if (input.ScanIndexForward === false) rows.reverse();
    const start = input.ExclusiveStartKey;
    if (start !== undefined) {
      const mark = tuple({ ...start, [skAttr]: start[skAttr] ?? start.SK });
      rows = rows.filter((r) =>
        input.ScanIndexForward === false ? tuple(r) < mark : tuple(r) > mark,
      );
    }
    const limit = input.Limit ?? rows.length;
    const evaluated = rows.slice(0, limit);
    const last = evaluated[evaluated.length - 1];
    const matching = evaluated.filter((r) =>
      holds(input.FilterExpression, r, input.ExpressionAttributeNames, v),
    );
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
      Items: matching.map((r) =>
        project(r, input.ProjectionExpression, input.ExpressionAttributeNames),
      ),
      ...(lek === undefined ? {} : { LastEvaluatedKey: lek }),
    };
  }
}

// ---------------------------------------------------------------------------
// The documents bucket
// ---------------------------------------------------------------------------

interface S3Object {
  body: Buffer;
  versionId: string;
  tagging: string | undefined;
  contentType: string | undefined;
}

export class MemS3 {
  readonly objects = new Map<string, S3Object>();
  /** Object versions deleted with a `VersionId` (the proof that a staging version is gone for good). */
  readonly deletedVersions: string[] = [];
  private seq = 0;

  newVersion(): string {
    this.seq += 1;
    return `v${String(this.seq).padStart(6, '0')}`;
  }
  /** What the browser does with the presigned POST: a new version of the staging key. */
  putStaging(docId: string, body: Buffer, sub = SUB): string {
    const versionId = this.newVersion();
    this.objects.set(documentS3Keys.staging(sub, docId), {
      body,
      versionId,
      tagging: undefined,
      contentType: undefined,
    });
    return versionId;
  }
  keys(prefix = ''): string[] {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
}

// ---------------------------------------------------------------------------
// The world
// ---------------------------------------------------------------------------

/** What a hook or a crash rule sees of a command. */
export interface Cmd {
  kind:
    | 'Get'
    | 'Put'
    | 'Update'
    | 'Delete'
    | 'Transact'
    | 'Query'
    | 'BatchGet'
    | 'S3Get'
    | 'S3Put'
    | 'S3Delete'
    | 'S3DeleteMany';
  input: Record<string, unknown>;
}

const MUTATING = new Set<Cmd['kind']>([
  'Put',
  'Update',
  'Delete',
  'Transact',
  'S3Put',
  'S3Delete',
  'S3DeleteMany',
]);

interface Hook {
  match: (cmd: Cmd) => boolean;
  run: () => unknown;
}

export const crashError = (): Error =>
  Object.assign(new Error('simulated crash'), { name: 'SimulatedCrash' });

export interface World {
  table: MemTable;
  s3: MemS3;
  clock: { now: Date; advance: (ms: number) => void };
  /** Runs `run` once, just before the next command matching `match`. */
  before: (match: (cmd: Cmd) => boolean, run: () => unknown) => void;
  /** The `n`-th mutating command from now on fails before (or after) its effect, once. */
  crashAt: (n: number, when: 'before' | 'after') => void;
  /** Mutating commands counted since the last `crashAt` or `resetCounts`. */
  mutations: () => number;
  resetCounts: () => void;
  /** Seeds the microtask delays of every command (undefined: none). */
  jitter: (seed: number | undefined) => void;
  /** Called after every command with its kind (the clock moves with the work). */
  onCommand: (fn: ((cmd: Cmd) => void) | undefined) => void;
  /** Every command seen, in order. */
  log: Cmd[];
}

const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
export { mulberry32 };

/** Fresh table, bucket and clocks behind the two mocked clients; call in `beforeEach`. */
export function createWorld(
  ddb: AwsClientStub<DynamoDBDocumentClient>,
  s3mock: AwsClientStub<S3Client>,
): World {
  ddb.reset();
  s3mock.reset();
  resetDocClient();
  resetDocumentsS3();
  resetAppLimitsCache();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = BUCKET;
  process.env.APP_ENV = 'dev';
  setTransactSleep(() => Promise.resolve());

  const table = new MemTable();
  const s3 = new MemS3();
  const hooks: Hook[] = [];
  const log: Cmd[] = [];
  let count = 0;
  let crash: { n: number; when: 'before' | 'after' } | undefined;
  let rng: (() => number) | undefined;
  let observer: ((cmd: Cmd) => void) | undefined;
  const clock = {
    now: new Date(START),
    advance(ms: number): void {
      clock.now = new Date(clock.now.getTime() + ms);
    },
  };

  const world: World = {
    table,
    s3,
    clock,
    log,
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
    jitter: (seed) => {
      rng = seed === undefined ? undefined : mulberry32(seed);
    },
    onCommand: (fn) => {
      observer = fn;
    },
  };

  /** One command: delay, hooks, crash rule, effect. */
  const run = async <T>(cmd: Cmd, effect: () => T): Promise<T> => {
    log.push(cmd);
    if (rng !== undefined) {
      for (let k = Math.floor(rng() * 5); k > 0; k -= 1) await Promise.resolve();
    }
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
    const out = effect();
    observer?.(cmd);
    if (crashAfter) throw crashError();
    return out;
  };

  const cmd = (kind: Cmd['kind'], input: unknown): Cmd => ({
    kind,
    input: input as Record<string, unknown>,
  });

  ddb
    .on(GetCommand)
    .callsFake(
      (input: {
        Key: { PK: string; SK: string };
        ProjectionExpression?: string;
        ExpressionAttributeNames?: Names;
      }) =>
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
  ddb.on(BatchGetCommand).callsFake(
    (input: {
      RequestItems: Record<
        string,
        {
          Keys: { PK: string; SK: string }[];
          ProjectionExpression?: string;
          ExpressionAttributeNames?: Names;
        }
      >;
    }) =>
      run(cmd('BatchGet', input), () => ({
        Responses: Object.fromEntries(
          Object.entries(input.RequestItems).map(([name, spec]) => [
            name,
            spec.Keys.flatMap((k) => {
              const row = table.get(k.PK, k.SK);
              return row === undefined
                ? []
                : [project(row, spec.ProjectionExpression, spec.ExpressionAttributeNames)];
            }),
          ]),
        ),
      })),
  );
  ddb.on(PutCommand).callsFake((input: WriteInput) =>
    run(cmd('Put', input), () => {
      table.doPut(input);
      return {};
    }),
  );
  ddb.on(UpdateCommand).callsFake((input: WriteInput & { ReturnValues?: string }) =>
    run(cmd('Update', input), () => {
      const row = table.doUpdate(input);
      return input.ReturnValues === 'ALL_NEW' ? { Attributes: structuredClone(row) } : {};
    }),
  );
  ddb.on(DeleteCommand).callsFake((input: WriteInput) =>
    run(cmd('Delete', input), () => {
      table.doDelete(input);
      return {};
    }),
  );
  ddb.on(TransactWriteCommand).callsFake((input: { TransactItems: TransactItem[] }) =>
    run(cmd('Transact', input), () => {
      table.transact(input.TransactItems);
      return {};
    }),
  );
  ddb
    .on(QueryCommand)
    .callsFake((input: Parameters<MemTable['query']>[0]) =>
      run(cmd('Query', input), () => table.query(input)),
    );

  // --- S3 -------------------------------------------------------------------
  s3mock.on(GetObjectCommand).callsFake((input: { Key: string; VersionId?: string }) =>
    run(cmd('S3Get', input), () => {
      const obj = s3.objects.get(input.Key);
      if (
        obj === undefined ||
        (input.VersionId !== undefined && obj.versionId !== input.VersionId)
      ) {
        throw Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' });
      }
      return { Body: sdkStreamMixin(Readable.from([obj.body])), VersionId: obj.versionId };
    }),
  );
  s3mock
    .on(PutObjectCommand)
    .callsFake((input: { Key: string; Body: Buffer; ContentType?: string; Tagging?: string }) =>
      run(cmd('S3Put', input), () => {
        // The scan gate: a vault object without the clean tag is refused.
        if (input.Key.startsWith('vault/') && input.Tagging !== 'scan-status=clean') {
          throw Object.assign(new Error('Access Denied'), { name: 'AccessDenied' });
        }
        const versionId = s3.newVersion();
        s3.objects.set(input.Key, {
          body: Buffer.from(input.Body),
          versionId,
          tagging: input.Tagging,
          contentType: input.ContentType,
        });
        return { VersionId: versionId };
      }),
    );
  s3mock.on(DeleteObjectCommand).callsFake((input: { Key: string; VersionId?: string }) =>
    run(cmd('S3Delete', input), () => {
      const obj = s3.objects.get(input.Key);
      if (input.VersionId === undefined) {
        s3.objects.delete(input.Key);
      } else {
        s3.deletedVersions.push(input.VersionId);
        if (obj?.versionId === input.VersionId) s3.objects.delete(input.Key);
      }
      return {};
    }),
  );
  s3mock.on(DeleteObjectsCommand).callsFake((input: { Delete: { Objects: { Key: string }[] } }) =>
    run(cmd('S3DeleteMany', input), () => {
      for (const o of input.Delete.Objects) s3.objects.delete(o.Key);
      return {};
    }),
  );

  // --- clocks -------------------------------------------------------------------
  setDocumentsClock(() => clock.now);
  setVaultDeps({ now: () => clock.now, sleep: () => Promise.resolve(), random: () => 0 });
  return world;
}

/** Restores the module clocks; call in `afterEach`. */
export function disposeWorld(): void {
  setDocumentsClock(undefined);
  setVaultDeps({});
}

// ---------------------------------------------------------------------------
// Matchers for hooks and crash rules
// ---------------------------------------------------------------------------

const txItems = (cmd: Cmd): TransactItem[] =>
  cmd.kind === 'Transact' ? (cmd.input.TransactItems as TransactItem[]) : [];

/** The document commit (006-G): a transaction whose first item sets `status = :available`. */
export const isCommit = (cmd: Cmd): boolean =>
  txItems(cmd)[0]?.Update?.ExpressionAttributeValues?.[':available'] === 'available' &&
  txItems(cmd)[0]?.Update?.ExpressionAttributeValues?.[':processing'] === 'processing';

/** A transaction touching a `LINK#REC#` item (link or unlink). */
export const isLinkTransaction = (cmd: Cmd): boolean =>
  txItems(cmd).some((t) => {
    const sk = (t.Put?.Item?.SK ?? t.Delete?.Key?.SK) as string | undefined;
    return sk?.startsWith('LINK#REC#') === true;
  });

/** The `ConditionCheck` on pet `petId` inside a transaction. */
export const checksPet =
  (petId: string) =>
  (cmd: Cmd): boolean =>
    txItems(cmd).some((t) => t.ConditionCheck?.Key?.PK === `PET#${petId}`);

// ---------------------------------------------------------------------------
// Seeds
// ---------------------------------------------------------------------------

export const seedProfile = (world: World, over: Row = {}): void =>
  world.table.put({
    PK: `USER#${SUB}`,
    SK: 'PROFILE',
    timeZone: 'Europe/Paris',
    homeCountry: 'FR',
    language: 'en',
    ...over,
  });

export const seedPet = (world: World, petId: string, over: Row = {}): void =>
  world.table.put({
    PK: `PET#${petId}`,
    SK: 'META',
    entityType: 'Pet',
    GSI1PK: `USER#${SUB}`,
    GSI1SK: `PET#active#${petId}`,
    ownerId: SUB,
    status: 'active',
    name: petId === PET_ID ? 'Rex' : 'Mina',
    version: 3,
    ...over,
  });

export const setPetStatus = (world: World, petId: string, status: string): void => {
  const meta = world.table.get(`PET#${petId}`, 'META')!;
  world.table.put({ ...meta, status, GSI1SK: `PET#${status}#${petId}` });
};

export const seedQuota = (world: World, storageQuotaBytes: number): void => {
  world.table.put({ ...keys.appConfig(), entityType: 'AppConfig', storageQuotaBytes });
  resetAppLimitsCache();
};

export const seedRecord = (world: World, petId: string, recordId: string, over: Row = {}): void =>
  world.table.put({
    ...keys.healthRecord(petId, recordId),
    entityType: 'HealthRecord',
    ownerId: SUB,
    recordId,
    petId,
    category: 'vaccination',
    date: '2026-03-01',
    product: 'Nobivac',
    vetName: 'Dr Martin',
    clinic: 'Clinique du Parc',
    valences: ['rabies'],
    version: 1,
    ...over,
  });

/** A fresh world: owner profile, two active pets. */
export function seedBasics(world: World): void {
  seedProfile(world);
  seedPet(world, PET_ID);
  seedPet(world, PET_ID_2);
}

let idSeq = 0;
export const newDocId = (): string => idFromKey(SUB, 'document', `scn-doc-${String(++idSeq)}`);
export const newRecordId = (): string => idFromKey(SUB, 'record', `scn-rec-${String(++idSeq)}`);
let keySeq = 0;
export const nextKey = (): string => `scn-key-${String(++keySeq).padStart(10, '0')}`;

/**
 * An `available` document as the processor leaves it (006-G): `DOC#`, one `PDOC#` per pet, the vault objects and the
 * `COUNTERS` it contributes to.
 */
export function seedAvailable(
  world: World,
  input: {
    docId?: string;
    petIds?: string[];
    sizeBytes?: number;
    pages?: number;
    title?: string;
  } = {},
): string {
  const docId = input.docId ?? newDocId();
  const petIds = input.petIds ?? [PET_ID];
  const sizeBytes = input.sizeBytes ?? 1000;
  const pages = input.pages ?? 2;
  const nowIso = world.clock.now.toISOString();
  const doc: Row = {
    ...keys.document(SUB, docId),
    LSI1SK: `DOC#2026-12-26#${docId}`,
    entityType: 'Document',
    ownerId: SUB,
    docId,
    title: input.title ?? 'Attestation',
    docType: 'insurance_certificate',
    sortDate: '2026-12-26',
    createdLocalDate: '2026-12-26',
    petIds,
    status: 'available',
    declaredMime: 'image/jpeg',
    declaredSize: sizeBytes,
    mime: 'image/jpeg',
    sizeBytes,
    pages,
    pageSizes: Array.from({ length: pages }, () => [800, 600]),
    s3Key: documentS3Keys.original(SUB, docId),
    thumbKey: documentS3Keys.thumb(SUB, docId),
    linkCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
    version: 3,
  };
  world.table.put(doc);
  for (const petId of petIds) world.table.put(buildPetDocumentLinkItem(doc, petId));
  const put = (key: string): void => {
    world.s3.objects.set(key, {
      body: Buffer.from('x'),
      versionId: world.s3.newVersion(),
      tagging: 'scan-status=clean',
      contentType: 'image/jpeg',
    });
  };
  put(documentS3Keys.original(SUB, docId));
  put(documentS3Keys.thumb(SUB, docId));
  for (let n = 1; n <= pages; n += 1) put(documentS3Keys.page(SUB, docId, n));
  const counters = world.table.get(`USER#${SUB}`, 'COUNTERS') ?? {
    PK: `USER#${SUB}`,
    SK: 'COUNTERS',
    entityType: 'UserCounters',
  };
  world.table.put({
    ...counters,
    storageBytesUsed: Number(counters.storageBytesUsed ?? 0) + sizeBytes,
    documents: Number(counters.documents ?? 0) + 1,
  });
  return docId;
}

// ---------------------------------------------------------------------------
// Drivers: the upload, the scan event, the processor
// ---------------------------------------------------------------------------

export interface UploadInput {
  bytes: Buffer;
  mime?: string;
  title?: string;
  petIds?: string[];
  key?: string;
}

/** Request (006-A) + the browser's POST to the staging key. */
export async function uploadDocument(
  world: World,
  input: UploadInput,
): Promise<{ docId: string; versionId: string; response: UploadResponse }> {
  const request = UploadRequestSchema.parse({
    files: [
      {
        mime: input.mime ?? 'image/jpeg',
        sizeBytes: input.bytes.length,
        title: input.title ?? 'Attestation',
        docType: 'insurance_certificate',
        petIds: input.petIds ?? [PET_ID],
      },
    ],
  });
  const { response } = await requestUploads({
    sub: SUB,
    idempotencyKey: input.key ?? nextKey(),
    request,
  });
  const docId = response.documents[0]!.docId;
  return { docId, versionId: world.s3.putStaging(docId, input.bytes), response };
}

/** The `ScanCompleted` event of a document staging object, as EventBridge delivers it. */
export const scanEvent = (
  docId: string,
  versionId: string | undefined,
  status: 'clean' | 'infected' | 'error' = 'clean',
  at: Date = START,
  signature = 'Test-Signature',
): unknown => ({
  source: 'truffe.av',
  'detail-type': 'ScanCompleted',
  detail: {
    env: 'dev',
    bucket: BUCKET,
    key: documentS3Keys.staging(SUB, docId),
    ...(versionId === undefined ? {} : { versionId }),
    status,
    ...(status === 'clean' ? {} : { signature }),
    engine: 'clamav-1.4.2',
    dbVersion: 'daily-27000',
    scannedAt: at.toISOString(),
  },
});

/** The processor Lambda handler on one scan event. */
export const deliver = (event: unknown): ReturnType<typeof docProcessorHandler> =>
  docProcessorHandler(event);

// ---------------------------------------------------------------------------
// Observers
// ---------------------------------------------------------------------------

export const doc = (world: World, docId: string): Row | undefined =>
  world.table.get(`USER#${SUB}`, `DOC#${docId}`);

export const docs = (world: World): Row[] => world.table.all('DOC#', `USER#${SUB}`);

export const counters = (world: World): { used: number; documents: number; unread: number } => {
  const c = world.table.get(`USER#${SUB}`, 'COUNTERS');
  return {
    used: Number(c?.storageBytesUsed ?? 0),
    documents: Number(c?.documents ?? 0),
    unread: Number(c?.unreadNotifications ?? 0),
  };
};

export const notifications = (world: World): Row[] => world.table.all('NOTIF#', `USER#${SUB}`);

export const pdocIds = (world: World, petId: string): string[] =>
  world.table
    .all('PDOC#', `PET#${petId}`)
    .map((r) => String(r.SK).slice('PDOC#'.length))
    .sort();

export const linkPairs = (world: World): Row[] =>
  [...world.table.rows.values()].filter((r) => String(r.SK).startsWith('LINK#'));

export const vaultKeysOf = (world: World, docId: string): string[] =>
  world.s3.keys(`vault/${SUB}/${docId}/`);

/**
 * Quiescent invariants of the whole slice (SC-006-006 and the link and index rules): usage equals the sum of the available
 * originals, the document counter equals the live documents, link counters equal the link pairs, pet lists mirror the
 * documents, no orphan or missing vault object, usage within the quota. Returns the violations (empty when sound).
 */
export function violations(world: World, options: { quota?: number } = {}): string[] {
  const out: string[] = [];
  const all = docs(world);
  const live = all.filter((d) => d.status === 'available' || d.status === 'deleting');
  const available = all.filter((d) => d.status === 'available');
  const c = counters(world);
  const sum = available.reduce((s, d) => s + Number(d.sizeBytes ?? 0), 0);
  const deleting = all.filter((d) => d.status === 'deleting');
  if (deleting.length === 0 && c.used !== sum)
    out.push(`usage ${c.used} != sum of available ${sum}`);
  if (deleting.length === 0 && c.documents !== live.length) {
    out.push(`documents counter ${c.documents} != ${live.length}`);
  }
  if (options.quota !== undefined && c.used > options.quota) {
    out.push(`usage ${c.used} above the quota ${options.quota}`);
  }
  const links = linkPairs(world);
  const recToDoc = links.filter((l) => String(l.SK).startsWith('LINK#REC#'));
  const docToRec = links.filter((l) => String(l.SK).startsWith('LINK#DOC#'));
  if (recToDoc.length !== docToRec.length) {
    out.push(`link halves differ: ${recToDoc.length} vs ${docToRec.length}`);
  }
  for (const l of recToDoc) {
    const mirror = world.table.get(
      String(l.PK),
      `LINK#DOC#${String(l.docId)}#REC#${String(l.recordId)}`,
    );
    if (mirror === undefined) out.push(`link without mirror ${String(l.SK)}`);
  }
  for (const rec of world.table.all('REC#')) {
    const n = recToDoc.filter((l) => l.PK === rec.PK && l.recordId === rec.recordId).length;
    if (Number(rec.docLinkCount ?? 0) !== n) {
      out.push(`record ${String(rec.recordId)} docLinkCount ${String(rec.docLinkCount)} != ${n}`);
    }
  }
  for (const d of available) {
    const n = recToDoc.filter((l) => l.docId === d.docId).length;
    if (Number(d.linkCount ?? 0) !== n) {
      out.push(`document ${String(d.docId)} linkCount ${String(d.linkCount)} != ${n}`);
    }
    for (const petId of d.petIds as string[]) {
      if (world.table.get(`PET#${petId}`, `PDOC#${String(d.docId)}`) === undefined) {
        out.push(`document ${String(d.docId)} has no PDOC# on ${petId}`);
      }
    }
    const expected = [
      documentS3Keys.original(SUB, String(d.docId)),
      documentS3Keys.thumb(SUB, String(d.docId)),
      ...Array.from({ length: Number(d.pages) }, (_, i) =>
        documentS3Keys.page(SUB, String(d.docId), i + 1),
      ),
    ].sort();
    const stored = vaultKeysOf(world, String(d.docId));
    if (JSON.stringify(expected) !== JSON.stringify(stored)) {
      out.push(`document ${String(d.docId)} vault objects ${stored.length} != ${expected.length}`);
    }
  }
  for (const p of world.table.all('PDOC#')) {
    const d = world.table.get(`USER#${SUB}`, `DOC#${String(p.docId)}`);
    const pet = String(p.PK).slice('PET#'.length);
    if (d === undefined || !(d.petIds as string[]).includes(pet)) {
      out.push(`PDOC# ${String(p.SK)} of ${pet} has no matching document`);
    }
  }
  for (const key of world.s3.keys(`vault/${SUB}/`)) {
    const id = key.split('/')[2]!;
    const d = doc(world, id);
    if (d?.status !== 'available') out.push(`orphan vault object ${key}`);
  }
  return out;
}
