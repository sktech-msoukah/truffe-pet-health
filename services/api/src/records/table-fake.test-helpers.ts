// Test helper (not a test file): a small in-memory evaluation of the Query and BatchGet commands of the timeline and the
// health status. It applies the key condition (equality + BETWEEN or begins_with), the filter (contains, IN, equality),
// the sort direction, `ExclusiveStartKey`, `Limit` (evaluated items, like DynamoDB) and the projection, so that a missing
// key attribute in a projection shows up in the tests.
import { BatchGetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import type { PlainItem } from '../platform/ddb-errors.ts';

type Names = Record<string, string>;
type Values = Record<string, unknown>;

interface QueryInput {
  IndexName?: string;
  KeyConditionExpression: string;
  FilterExpression?: string;
  ProjectionExpression?: string;
  ExpressionAttributeNames?: Names;
  ExpressionAttributeValues: Values;
  ScanIndexForward?: boolean;
  Limit?: number;
  ExclusiveStartKey?: Record<string, unknown>;
}

const PARTITION_OF: Record<string, string> = { GSI1: 'GSI1PK', LSI1: 'PK', LSI2: 'PK' };

const asText = (v: unknown): string => (typeof v === 'string' ? v : '');

function filterHolds(input: QueryInput, item: PlainItem): boolean {
  const expression = input.FilterExpression;
  if (expression === undefined) return true;
  const names = input.ExpressionAttributeNames ?? {};
  const values = input.ExpressionAttributeValues;
  return expression.split(' AND ').every((part) => {
    const contains = /^contains\((#\w+), (:\w+)\)$/.exec(part);
    if (contains) return asText(item[names[contains[1]!]!]).includes(String(values[contains[2]!]));
    const inList = /^(#\w+) IN \((.*)\)$/.exec(part);
    if (inList)
      return inList[2]!
        .split(', ')
        .map((v) => values[v])
        .includes(item[names[inList[1]!]!]);
    const equal = /^(#\w+) = (:\w+)$/.exec(part);
    if (equal) return item[names[equal[1]!]!] === values[equal[2]!];
    throw new Error(`unsupported filter: ${part}`);
  });
}

function project(input: QueryInput, item: PlainItem): PlainItem {
  if (input.ProjectionExpression === undefined) return item;
  const names = input.ExpressionAttributeNames ?? {};
  const out: PlainItem = {};
  for (const ref of input.ProjectionExpression.split(', ')) {
    const attr = names[ref] ?? ref;
    if (item[attr] !== undefined) out[attr] = item[attr];
  }
  return out;
}

export function runQuery(
  table: readonly PlainItem[],
  input: QueryInput,
): {
  Items: PlainItem[];
  LastEvaluatedKey?: Record<string, unknown>;
} {
  const values = input.ExpressionAttributeValues;
  const index = input.IndexName ?? '';
  const partitionAttr = PARTITION_OF[index] ?? 'PK';
  const sortAttr = index === 'GSI1' ? 'GSI1SK' : index === 'LSI1' ? 'LSI1SK' : 'LSI2SK';
  const between = input.KeyConditionExpression.endsWith('BETWEEN :lo AND :hi');
  const rows = table
    .filter((item) => item[partitionAttr] === values[':pk'] && typeof item[sortAttr] === 'string')
    .filter((item) => {
      const sort = String(item[sortAttr]);
      return between
        ? sort >= String(values[':lo']) && sort <= String(values[':hi'])
        : sort.startsWith(String(values[':prefix']));
    })
    .sort((a, b) => (String(a[sortAttr]) < String(b[sortAttr]) ? -1 : 1));
  if (input.ScanIndexForward === false) rows.reverse();
  const after = input.ExclusiveStartKey?.[sortAttr];
  const rest =
    after === undefined
      ? rows
      : rows.filter((item) =>
          input.ScanIndexForward === false
            ? String(item[sortAttr]) < asText(after)
            : String(item[sortAttr]) > asText(after),
        );
  const limit = input.Limit ?? rest.length;
  const evaluated = rest.slice(0, limit);
  const last = evaluated[evaluated.length - 1];
  return {
    Items: evaluated.filter((item) => filterHolds(input, item)).map((item) => project(input, item)),
    ...(rest.length > limit && last !== undefined
      ? {
          LastEvaluatedKey: Object.fromEntries(
            ['PK', 'SK', sortAttr, partitionAttr]
              .filter((k) => last[k] !== undefined)
              .map((k) => [k, last[k]]),
          ),
        }
      : {}),
  };
}

/** Makes Query and BatchGet answer from `table` (read live, so tests can push items). */
export function installTable(ddb: AwsClientStub<DynamoDBDocumentClient>, table: PlainItem[]): void {
  ddb.on(QueryCommand).callsFake((input: QueryInput) => runQuery(table, input));
  ddb
    .on(BatchGetCommand)
    .callsFake(
      (input: { RequestItems: Record<string, { Keys: { PK: string; SK: string }[] }> }) => ({
        Responses: Object.fromEntries(
          Object.entries(input.RequestItems).map(([name, spec]) => [
            name,
            spec.Keys.flatMap((key) => table.filter((i) => i.PK === key.PK && i.SK === key.SK)),
          ]),
        ),
      }),
    );
}
