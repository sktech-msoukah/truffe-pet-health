// Test fixture (not a test file) of the 009 depth suites T038: the `TransactWriteItems` of the rules write paths on the 007
// in-memory table. The shared evaluator (`documents/scenarios/world.ts`) has no document paths (`#run.#rid`, `SET #ver.#v`),
// no `attribute_type` and no nested `list_append(if_not_exists(...))`, which the rules transactions use. This evaluator
// covers exactly that grammar; a transaction that touches a `RULES#` item goes through it, every other one through the shared
// table untouched. Conditions are evaluated against the state before the transaction (all or nothing), like DynamoDB.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- untyped table rows and expressions */
import { marshall } from '@aws-sdk/util-dynamodb';
import type { MemTable } from '../documents/scenarios/world.ts';

type Row = Record<string, any>;
type Names = Record<string, string> | undefined;
type Values = Record<string, any> | undefined;

interface Part {
  TableName?: string;
  Key?: { PK: string; SK: string };
  Item?: Row;
  UpdateExpression?: string;
  ConditionExpression?: string;
  ExpressionAttributeNames?: Names;
  ExpressionAttributeValues?: Values;
  ReturnValuesOnConditionCheckFailure?: string;
}
interface TxItem {
  Put?: Part;
  Update?: Part;
  Delete?: Part;
  ConditionCheck?: Part;
}

const PATH = /[#:]?[A-Za-z_][A-Za-z0-9_]*(?:\.#?[A-Za-z_][A-Za-z0-9_]*)*/;
const TOKEN = new RegExp(`\\s*(<>|<=|>=|=|<|>|\\(|\\)|,|-?\\d+|${PATH.source})`, 'y');

function tokenize(expr: string): string[] {
  const out: string[] = [];
  TOKEN.lastIndex = 0;
  for (;;) {
    if (expr.slice(TOKEN.lastIndex).trim() === '') return out;
    const m = TOKEN.exec(expr);
    if (m === null) throw new Error(`RulesTable: cannot tokenise "${expr}"`);
    out.push(m[1]!);
  }
}

const seg = (s: string, names: Names): string => (s.startsWith('#') ? (names?.[s] ?? s) : s);
const pathOf = (tok: string, names: Names): string[] => tok.split('.').map((s) => seg(s, names));
const getPath = (row: Row | undefined, path: string[]): any =>
  path.reduce<any>((o, k) => (o === undefined || o === null ? undefined : o[k]), row);

function setPath(row: Row, path: string[], value: unknown): void {
  let o = row;
  for (const k of path.slice(0, -1)) {
    if (typeof o[k] !== 'object' || o[k] === null)
      throw new Error(`RulesTable: no document path ${path.join('.')}`);
    o = o[k];
  }
  o[path[path.length - 1]!] = value;
}
function removePath(row: Row, path: string[]): void {
  const parent = getPath(row, path.slice(0, -1));
  if (path.length === 1) delete row[path[0]!];
  else if (parent !== undefined && parent !== null) delete parent[path[path.length - 1]!];
}

const TYPE_OF = (v: unknown): string =>
  v === null
    ? 'NULL'
    : typeof v === 'string'
      ? 'S'
      : typeof v === 'number'
        ? 'N'
        : typeof v === 'boolean'
          ? 'BOOL'
          : Array.isArray(v)
            ? 'L'
            : v instanceof Uint8Array
              ? 'B'
              : 'M';

/** A condition expression against `row` (undefined: the item does not exist). */
export function holds(
  expr: string | undefined,
  row: Row | undefined,
  names: Names,
  values: Values,
): boolean {
  if (expr === undefined) return true;
  const t = tokenize(expr);
  let i = 0;
  const attr = (tok: string): any => getPath(row, pathOf(tok, names));
  const operand = (): any => {
    const tok = t[i++]!;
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
    if (tok === 'attribute_type') {
      i += 2;
      const v = attr(t[i++]!);
      i += 1;
      const wanted = operand();
      i += 1;
      return v !== undefined && TYPE_OF(v) === wanted;
    }
    if (tok === 'begins_with') {
      i += 2;
      const a = operand();
      i += 1;
      const b = operand();
      i += 1;
      return typeof a === 'string' && a.startsWith(String(b));
    }
    const left = operand();
    const op = t[i++]!;
    const right = operand();
    switch (op) {
      case '=':
        return left === right;
      case '<>':
        return left !== right;
      default:
        if (left === undefined || right === undefined || typeof left !== typeof right) return false;
        return op === '<'
          ? left < right
          : op === '<='
            ? left <= right
            : op === '>'
              ? left > right
              : left >= right;
    }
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
  if (i < t.length) throw new Error(`RulesTable: trailing tokens in "${expr}"`);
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

function applyUpdate(row: Row, expr: string, names: Names, values: Values): void {
  const value = (src: string): any => {
    const s = src.trim();
    let m = /^if_not_exists\((.*)\)$/s.exec(s);
    if (m) {
      const [a, b] = splitTop(m[1]!);
      return getPath(row, pathOf(a!, names)) ?? value(b!);
    }
    m = /^list_append\((.*)\)$/s.exec(s);
    if (m) {
      const [a, b] = splitTop(m[1]!);
      return [...(value(a!) ?? []), ...(value(b!) ?? [])];
    }
    m = /^(\S+)\s+([+-])\s+(\S+)$/.exec(s);
    if (m) {
      const l = Number(value(m[1]!) ?? 0);
      const r = Number(value(m[3]!));
      return m[2] === '+' ? l + r : l - r;
    }
    if (s.startsWith(':')) return structuredClone(values?.[s]);
    return getPath(row, pathOf(s, names));
  };
  const parts = expr
    .split(/\b(SET|REMOVE|ADD|DELETE)\b/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (let p = 0; p < parts.length; p += 2) {
    const kw = parts[p]!;
    for (const item of splitTop(parts[p + 1] ?? '')) {
      if (kw === 'REMOVE') removePath(row, pathOf(item, names));
      else if (kw === 'ADD') {
        const [a, v] = item.split(/\s+/) as [string, string];
        const path = pathOf(a, names);
        setPath(row, path, Number(getPath(row, path) ?? 0) + Number(values?.[v]));
      } else if (kw === 'SET') {
        const eq = item.indexOf(' = ');
        setPath(row, pathOf(item.slice(0, eq).trim(), names), value(item.slice(eq + 3)));
      } else throw new Error(`RulesTable: unsupported update clause ${kw}`);
    }
  }
}

const wire = (row: Row): unknown =>
  marshall(row, { removeUndefinedValues: true, convertClassInstanceToMap: true });

const partOf = (t: TxItem): Part => (t.Put ?? t.Update ?? t.Delete ?? t.ConditionCheck)!;
const keyOf = (p: Part): { PK: string; SK: string } =>
  p.Key ?? { PK: String(p.Item!.PK), SK: String(p.Item!.SK) };

/** True when the transaction touches an item of the rules partition. */
export const touchesRules = (items: readonly TxItem[]): boolean =>
  items.some((t) => keyOf(partOf(t)).PK.startsWith('RULES#'));

/** One `TransactWriteItems`: every condition against the pre-state, then every effect; one failure cancels all. */
export function rulesTransact(table: MemTable, items: readonly TxItem[]): void {
  const targets = items.map((t) => {
    const part = partOf(t);
    const key = keyOf(part);
    return { t, part, key, existing: table.get(key.PK, key.SK) };
  });
  const reasons = targets.map(({ part, existing }) =>
    holds(
      part.ConditionExpression,
      existing,
      part.ExpressionAttributeNames,
      part.ExpressionAttributeValues,
    )
      ? { Code: 'None' }
      : {
          Code: 'ConditionalCheckFailed',
          ...(part.ReturnValuesOnConditionCheckFailure === 'ALL_OLD' && existing !== undefined
            ? { Item: wire(existing) }
            : {}),
        },
  );
  if (reasons.some((r) => r.Code !== 'None')) {
    throw Object.assign(new Error('Transaction cancelled'), {
      name: 'TransactionCanceledException',
      CancellationReasons: reasons,
    });
  }
  for (const { t, part, key, existing } of targets) {
    if (t.Put !== undefined) table.put(t.Put.Item!);
    else if (t.Update !== undefined) {
      const row: Row = structuredClone(existing ?? { PK: key.PK, SK: key.SK });
      applyUpdate(
        row,
        part.UpdateExpression!,
        part.ExpressionAttributeNames,
        part.ExpressionAttributeValues,
      );
      table.put(row);
    } else if (t.Delete !== undefined) table.rows.delete(`${key.PK}|${key.SK}`);
  }
}

/** Routes the rules transactions of `table` through this evaluator; every other transaction is untouched. */
export function installRulesTransactions(table: MemTable): void {
  const shared = table.transact.bind(table);
  table.transact = (items: readonly any[]): void =>
    touchesRules(items) ? rulesTransact(table, items) : shared(items);
}
