// Test fixture (not a test file): an in-memory single table behind the mocked DocumentClient, with the small
// expression subset that the sweep, the sender and the notification writer use (SET / REMOVE / ADD / DELETE, size(), equality,
// `<`, parenthesised groups, `attribute_(not_)exists`, AND / OR, `begins_with`, `BETWEEN`). It makes the idempotency suites real:
// a second run sees what the first one wrote.
import {
  BatchGetCommand,
  BatchWriteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import { marshall } from '@aws-sdk/util-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';

export type Row = Record<string, unknown>;
type Names = Record<string, string> | undefined;
type Values = Record<string, unknown> | undefined;

interface WriteInput {
  Key?: { PK: string; SK: string };
  Item?: Row;
  UpdateExpression?: string;
  ConditionExpression?: string;
  ExpressionAttributeNames?: Names;
  ExpressionAttributeValues?: Values;
}

export class FakeTable {
  readonly rows = new Map<string, Row>();
  /** Commands that throw once before their effect (a crash after SES, a throttle, ...). */
  failNext: ((kind: string, input: WriteInput) => Error | undefined) | undefined;

  static key = (pk: string, sk: string): string => `${pk}|${sk}`;

  get(pk: string, sk: string): Row | undefined {
    return this.rows.get(FakeTable.key(pk, sk));
  }

  put(row: Row): void {
    this.rows.set(FakeTable.key(String(row.PK), String(row.SK)), structuredClone(row));
  }

  all(prefix?: string): Row[] {
    return [...this.rows.values()].filter(
      (r) => prefix === undefined || String(r.SK).startsWith(prefix),
    );
  }

  // --- expressions -------------------------------------------------------

  private attr(row: Row | undefined, token: string, names: Names): unknown {
    const name = token.startsWith('#') ? (names?.[token] ?? token) : token;
    return row?.[name];
  }

  private value(token: string, values: Values): unknown {
    return values?.[token];
  }

  private atom(row: Row | undefined, atom: string, names: Names, values: Values): boolean {
    const a = atom.trim();
    let m = /^attribute_not_exists\((.+)\)$/.exec(a);
    if (m) return this.attr(row, m[1]!, names) === undefined;
    m = /^attribute_exists\((.+)\)$/.exec(a);
    if (m) return this.attr(row, m[1]!, names) !== undefined;
    // size(path) <op> :v (a set, list, map or string; false when the attribute is absent, like DynamoDB)
    const sized = /^size\((.+)\) (=|<|<>|<=|>=|>) (:\w+)$/.exec(a);
    if (sized) {
      const target = this.attr(row, sized[1]!, names);
      if (target === undefined) return false;
      const n =
        target instanceof Set || target instanceof Map
          ? target.size
          : Array.isArray(target) || typeof target === 'string'
            ? target.length
            : Object.keys(target as object).length;
      return this.compare(n, sized[2]!, this.value(sized[3]!, values) as number);
    }
    m = /^(\S+) (=|<|<>|<=|>=|>) (:\w+)$/.exec(a);
    if (m) {
      const left = this.attr(row, m[1]!, names) as never;
      const right = this.value(m[3]!, values) as never;
      switch (m[2]) {
        case '=':
          return left === right;
        case '<>':
          return left !== right;
        case '<':
          return left !== undefined && left < right;
        case '<=':
          return left !== undefined && left <= right;
        case '>':
          return left !== undefined && left > right;
        default:
          return left !== undefined && left >= right;
      }
    }
    throw new Error(`FakeTable: unsupported condition atom "${a}"`);
  }

  /** Splits at a top-level (outside parentheses) separator such as ' OR ' or ' AND '. */
  private splitTop(expr: string, sep: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < expr.length; i += 1) {
      const ch = expr[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      else if (depth === 0 && expr.startsWith(sep, i)) {
        out.push(expr.slice(start, i));
        start = i + sep.length;
        i += sep.length - 1;
      }
    }
    out.push(expr.slice(start));
    return out;
  }

  private evaluate(row: Row | undefined, raw: string, names: Names, values: Values): boolean {
    const expr = raw.trim();
    const ors = this.splitTop(expr, ' OR ');
    if (ors.length > 1) return ors.some((p) => this.evaluate(row, p, names, values));
    const ands = this.splitTop(expr, ' AND ');
    if (ands.length > 1) return ands.every((p) => this.evaluate(row, p, names, values));
    // a fully parenthesised group: "( ... )" (not a function call such as attribute_exists(x))
    if (expr.startsWith('(') && expr.endsWith(')')) {
      return this.evaluate(row, expr.slice(1, -1), names, values);
    }
    return this.atom(row, expr, names, values);
  }

  private compare(left: number, op: string, right: number): boolean {
    switch (op) {
      case '=':
        return left === right;
      case '<>':
        return left !== right;
      case '<':
        return left < right;
      case '<=':
        return left <= right;
      case '>':
        return left > right;
      default:
        return left >= right;
    }
  }

  private condition(row: Row | undefined, expr: string | undefined, names: Names, values: Values) {
    if (expr === undefined) return true;
    return this.evaluate(row, expr, names, values);
  }

  private apply(row: Row, expr: string, names: Names, values: Values): void {
    const parts = expr
      .split(/\b(SET|REMOVE|ADD|DELETE)\b/)
      .map((s) => s.trim())
      .filter(Boolean);
    const resolve = (t: string): string => (t.startsWith('#') ? (names?.[t] ?? t) : t);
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
    for (let i = 0; i < parts.length; i += 2) {
      const kw = parts[i]!;
      for (const item of splitTop(parts[i + 1] ?? '')) {
        if (kw === 'REMOVE') delete row[resolve(item)];
        else if (kw === 'ADD') {
          const [attr, val] = item.split(/\s+/) as [string, string];
          const add = values?.[val];
          if (add instanceof Set) {
            // ADD to a set: union (the attribute is created when absent)
            row[resolve(attr)] = new Set([...((row[resolve(attr)] as Set<unknown>) ?? []), ...add]);
          } else {
            row[resolve(attr)] = ((row[resolve(attr)] as number | undefined) ?? 0) + Number(add);
          }
        } else if (kw === 'DELETE') {
          // DELETE elements from a set; a set that becomes empty removes the attribute; absent is a no-op
          const [attr, val] = item.split(/\s+/) as [string, string];
          const current = row[resolve(attr)] as Set<unknown> | undefined;
          if (current === undefined) continue;
          const left = new Set([...current].filter((x) => !(values?.[val] as Set<unknown>).has(x)));
          if (left.size === 0) delete row[resolve(attr)];
          else row[resolve(attr)] = left;
        } else {
          const eq = item.indexOf(' = ');
          const lhs = resolve(item.slice(0, eq).trim());
          const rhs = item.slice(eq + 3).trim();
          let m = /^if_not_exists\((.+?),\s*(:\w+)\)$/.exec(rhs);
          if (m) row[lhs] = row[resolve(m[1]!)] ?? values?.[m[2]!];
          else if ((m = /^(\S+) \+ (:\w+)$/.exec(rhs))) {
            row[lhs] = ((row[resolve(m[1]!)] as number | undefined) ?? 0) + Number(values?.[m[2]!]);
          } else row[lhs] = structuredClone(values?.[rhs]);
        }
      }
    }
  }

  private conditionError(row: Row | undefined): Error {
    return Object.assign(new Error('conditional'), {
      name: 'ConditionalCheckFailedException',
      ...(row === undefined ? {} : { Item: marshall(row, { removeUndefinedValues: true }) }),
    });
  }

  // --- operations ----------------------------------------------------------

  doPut(input: WriteInput): void {
    const item = input.Item!;
    const existing = this.get(String(item.PK), String(item.SK));
    if (
      !this.condition(
        existing,
        input.ConditionExpression,
        input.ExpressionAttributeNames,
        input.ExpressionAttributeValues,
      )
    ) {
      throw this.conditionError(existing);
    }
    this.put(item);
  }

  doUpdate(input: WriteInput): Row {
    const { PK, SK } = input.Key!;
    const existing = this.get(PK, SK);
    if (
      !this.condition(
        existing,
        input.ConditionExpression,
        input.ExpressionAttributeNames,
        input.ExpressionAttributeValues,
      )
    ) {
      throw this.conditionError(existing);
    }
    const row: Row = structuredClone(existing ?? { PK, SK });
    this.apply(
      row,
      input.UpdateExpression!,
      input.ExpressionAttributeNames,
      input.ExpressionAttributeValues,
    );
    this.put(row);
    return row;
  }

  /** A `ConditionCheck` of a transaction: the condition only, no write. */
  doCheck(input: WriteInput): void {
    const { PK, SK } = input.Key!;
    const existing = this.get(PK, SK);
    if (
      !this.condition(
        existing,
        input.ConditionExpression,
        input.ExpressionAttributeNames,
        input.ExpressionAttributeValues,
      )
    ) {
      throw this.conditionError(existing);
    }
  }

  /** Installs the command handlers on the mock. */
  install(ddb: AwsClientStub<DynamoDBDocumentClient>): void {
    const guard = (kind: string, input: WriteInput): void => {
      const error = this.failNext?.(kind, input);
      if (error !== undefined) throw error;
    };
    ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => ({
      Item: structuredClone(this.get(input.Key.PK, input.Key.SK)),
    }));
    ddb
      .on(BatchGetCommand)
      .callsFake(
        (input: { RequestItems: Record<string, { Keys: { PK: string; SK: string }[] }> }) => {
          const out: Record<string, Row[]> = {};
          for (const [table, spec] of Object.entries(input.RequestItems)) {
            out[table] = spec.Keys.flatMap((k) => {
              const r = this.get(k.PK, k.SK);
              return r === undefined ? [] : [structuredClone(r)];
            });
          }
          return { Responses: out };
        },
      );
    ddb.on(PutCommand).callsFake((input: WriteInput) => {
      guard('Put', input);
      this.doPut(input);
      return {};
    });
    ddb.on(UpdateCommand).callsFake((input: WriteInput) => {
      guard('Update', input);
      return { Attributes: structuredClone(this.doUpdate(input)) };
    });
    ddb
      .on(TransactWriteCommand)
      .callsFake(
        (input: {
          TransactItems: { Put?: WriteInput; Update?: WriteInput; ConditionCheck?: WriteInput }[];
        }) => {
          const snapshot = new Map([...this.rows].map(([k, v]) => [k, structuredClone(v)]));
          const reasons: Row[] = [];
          let failed = false;
          for (const t of input.TransactItems) {
            try {
              if (t.Put !== undefined) this.doPut(t.Put);
              else if (t.Update !== undefined) this.doUpdate(t.Update);
              else if (t.ConditionCheck !== undefined) this.doCheck(t.ConditionCheck);
              reasons.push({ Code: 'None' });
            } catch (error) {
              failed = true;
              const item = (error as { Item?: Row }).Item;
              reasons.push({
                Code: 'ConditionalCheckFailed',
                ...(item === undefined ? {} : { Item: item }),
              });
            }
          }
          if (failed) {
            this.rows.clear();
            for (const [k, v] of snapshot) this.rows.set(k, v);
            throw Object.assign(new Error('cancelled'), {
              name: 'TransactionCanceledException',
              CancellationReasons: reasons,
            });
          }
          return {};
        },
      );
    ddb
      .on(BatchWriteCommand)
      .callsFake(
        (input: {
          RequestItems: Record<
            string,
            { PutRequest?: { Item: Row }; DeleteRequest?: { Key: { PK: string; SK: string } } }[]
          >;
        }) => {
          for (const requests of Object.values(input.RequestItems)) {
            for (const r of requests) {
              if (r.PutRequest !== undefined) this.put(r.PutRequest.Item);
              else if (r.DeleteRequest !== undefined) {
                this.rows.delete(FakeTable.key(r.DeleteRequest.Key.PK, r.DeleteRequest.Key.SK));
              }
            }
          }
          return {};
        },
      );
    ddb
      .on(QueryCommand)
      .callsFake(
        (input: {
          IndexName?: string;
          Limit?: number;
          ExclusiveStartKey?: { PK: string; SK: string };
          FilterExpression?: string;
          ExpressionAttributeNames?: Record<string, string>;
          ScanIndexForward?: boolean;
          Select?: string;
          ExpressionAttributeValues: Record<string, string>;
        }) => {
          const v = input.ExpressionAttributeValues;
          const index = input.IndexName;
          let rows = this.all();
          if (index === 'GSI2') {
            rows = rows
              .filter(
                (r) =>
                  r.GSI2PK === v[':pk'] &&
                  (v[':u'] === undefined || String(r.GSI2SK).startsWith(v[':u'])),
              )
              .sort((a, b) => String(a.GSI2SK).localeCompare(String(b.GSI2SK)));
          } else if (index === 'GSI1') {
            rows = rows.filter((r) => {
              if (r.GSI1PK !== v[':pk']) return false;
              const sk = String(r.GSI1SK);
              if (v[':lo'] !== undefined) return sk >= v[':lo'] && sk <= v[':hi']!;
              return sk.startsWith(v[':p']!);
            });
            rows.sort((a, b) => String(a.GSI1SK).localeCompare(String(b.GSI1SK)));
          } else if (index === undefined) {
            // Main table: `PK = :pk AND begins_with(SK, :prefix)` or `SK BETWEEN :lo AND :hi`, optional filter.
            rows = rows
              .filter((r) => {
                if (r.PK !== v[':pk']) return false;
                const sk = String(r.SK);
                if (v[':lo'] !== undefined) return sk >= v[':lo'] && sk <= v[':hi']!;
                return sk.startsWith(v[':prefix']!);
              })
              .filter((r) =>
                this.condition(
                  r,
                  input.FilterExpression,
                  input.ExpressionAttributeNames,
                  input.ExpressionAttributeValues,
                ),
              )
              .sort((a, b) => String(a.SK).localeCompare(String(b.SK)));
            if (input.ScanIndexForward === false) rows.reverse();
            if (input.Select === 'COUNT') return { Count: rows.length };
          } else throw new Error('FakeTable: unsupported query');
          let start = 0;
          if (input.ExclusiveStartKey !== undefined) {
            start =
              rows.findIndex(
                (r) => r.PK === input.ExclusiveStartKey!.PK && r.SK === input.ExclusiveStartKey!.SK,
              ) + 1;
          }
          const limit = input.Limit ?? rows.length;
          const page = rows.slice(start, start + limit);
          const more = start + limit < rows.length;
          const last = page[page.length - 1];
          return {
            Items: page.map((r) =>
              index === 'GSI2'
                ? { PK: r.PK, SK: r.SK, GSI2PK: r.GSI2PK, GSI2SK: r.GSI2SK }
                : structuredClone(r),
            ),
            ...(more && last !== undefined
              ? { LastEvaluatedKey: { PK: last.PK, SK: last.SK } }
              : {}),
          };
        },
      );
  }
}
