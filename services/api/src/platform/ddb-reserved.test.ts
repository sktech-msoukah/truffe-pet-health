import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  DYNAMODB_RESERVED_WORDS,
  assertSafeExpressions,
  findExpressionViolations,
  isReservedWord,
} from './ddb-reserved.ts';

describe('[NFR-006] DynamoDB reserved words', () => {
  it('[NFR-006] holds the published list and matches case-insensitively', () => {
    expect(DYNAMODB_RESERVED_WORDS.size).toBe(573);
    for (const w of [
      'timeZone',
      'status',
      'state',
      'name',
      'type',
      'read',
      'ttl',
      'value',
      'size',
      'date',
      'user',
      'year',
    ]) {
      expect(isReservedWord(w), w).toBe(true);
    }
    for (const w of [
      'PK',
      'SK',
      'version',
      'seq',
      'petId',
      'dueDate',
      'sendAtUtc',
      'expiresAt',
      'channels',
    ]) {
      expect(isReservedWord(w), w).toBe(false);
    }
  });

  it('[NFR-006] flags the 003 failure: a bare timeZone in a ProjectionExpression', () => {
    const input = {
      TableName: 't',
      Key: { PK: 'a', SK: 'b' },
      ProjectionExpression: 'timeZone, version',
    };
    expect(findExpressionViolations(input)).toEqual([
      { location: 'input.ProjectionExpression', kind: 'reserved', token: 'timeZone' },
    ]);
    expect(() => assertSafeExpressions(new GetCommand(input))).toThrow(
      /reserved 'timeZone'.*GetCommand|GetCommand.*reserved 'timeZone'/,
    );
  });

  it('[NFR-006] accepts names that go through ExpressionAttributeNames', () => {
    const input = {
      TableName: 't',
      Key: { PK: 'a', SK: 'b' },
      ProjectionExpression: '#tz, version, #status',
      ExpressionAttributeNames: { '#tz': 'timeZone', '#status': 'status' },
    };
    expect(findExpressionViolations(input)).toEqual([]);
  });

  it('[NFR-006] reads every expression field and nested paths', () => {
    const input = {
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :p)',
      FilterExpression: 'notify.sendTime = :t AND #s <> :x AND size(channels) > :n',
      ConditionExpression: 'attribute_exists(PK) AND #v = :v',
      UpdateExpression:
        'SET notify.language = :l, #v = #v + :one REMOVE temp ADD counter :one DELETE tags :tag',
      ExpressionAttributeNames: { '#s': 'status', '#v': 'version' },
      ExpressionAttributeValues: {
        ':pk': 1,
        ':p': 1,
        ':t': 1,
        ':x': 1,
        ':n': 1,
        ':v': 1,
        ':l': 1,
        ':one': 1,
        ':tag': 1,
      },
    };
    const found = findExpressionViolations(input).map((v) => `${v.kind}:${v.token}`);
    expect(found).toEqual(['reserved:language', 'reserved:temp', 'reserved:counter']);
  });

  it('[NFR-006] grammar keywords and functions are not flagged', () => {
    const input = {
      ConditionExpression:
        'attribute_not_exists(PK) OR (NOT attribute_type(a, :t) AND #n BETWEEN :a AND :b AND #n IN (:a, :b) AND contains(#n, :a))',
      UpdateExpression: 'SET #n = list_append(if_not_exists(#n, :e), :a)',
      ExpressionAttributeNames: { '#n': 'name' },
      ExpressionAttributeValues: { ':t': 1, ':a': 1, ':b': 1, ':e': 1 },
    };
    expect(findExpressionViolations(input)).toEqual([]);
  });

  it('[NFR-006] flags an unknown function name that is a reserved word', () => {
    const found = findExpressionViolations({
      FilterExpression: 'count(#a) > :n',
      ExpressionAttributeNames: { '#a': 'a' },
      ExpressionAttributeValues: { ':n': 1 },
    });
    expect(found).toEqual([
      { location: 'input.FilterExpression', kind: 'reserved', token: 'count' },
    ]);
  });

  it('[NFR-006] flags undefined and unused placeholders', () => {
    const found = findExpressionViolations({
      UpdateExpression: 'SET #a = :a',
      ExpressionAttributeNames: { '#a': 'a', '#b': 'b' },
      ExpressionAttributeValues: { ':b': 1 },
    }).map((v) => `${v.kind}:${v.token}`);
    expect(found).toEqual(['undefined-value::a', 'unused-name:#b', 'unused-value::b']);
    expect(
      findExpressionViolations({
        FilterExpression: '#z = :z',
        ExpressionAttributeNames: {},
        ExpressionAttributeValues: {},
      }).map((v) => v.kind),
    ).toEqual(['undefined-name', 'undefined-value']);
  });

  it('[NFR-006] checks each item of a TransactWriteItems and reports its position', () => {
    const cmd = new TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: 't',
            Item: { PK: 'a' },
            ConditionExpression: 'attribute_not_exists(PK)',
          },
        },
        {
          Update: {
            TableName: 't',
            Key: { PK: 'a' },
            UpdateExpression: 'SET state = :s',
            ExpressionAttributeValues: { ':s': 1 },
          },
        },
        {
          ConditionCheck: {
            TableName: 't',
            Key: { PK: 'a' },
            ConditionExpression: '#st = :p',
            ExpressionAttributeNames: { '#st': 'state' },
            ExpressionAttributeValues: { ':p': 1 },
          },
        },
      ],
    });
    expect(findExpressionViolations(cmd.input)).toEqual([
      { location: 'TransactItems[1].Update.UpdateExpression', kind: 'reserved', token: 'state' },
    ]);
    expect(() => assertSafeExpressions(cmd)).toThrow(
      /TransactItems\[1\]\.Update\.UpdateExpression/,
    );
  });

  it('[NFR-006] checks BatchGet per-table projections', () => {
    const found = findExpressionViolations({
      RequestItems: { t: { Keys: [{ PK: 'a' }], ProjectionExpression: 'name' } },
    });
    expect(found).toEqual([
      { location: 'RequestItems.t.ProjectionExpression', kind: 'reserved', token: 'name' },
    ]);
  });

  it('[NFR-006] ignores inputs without expressions and non-objects', () => {
    expect(findExpressionViolations({ TableName: 't', Key: { PK: 'a' } })).toEqual([]);
    expect(findExpressionViolations(undefined)).toEqual([]);
    expect(() => assertSafeExpressions(undefined)).not.toThrow();
  });
});

describe('[NFR-006] expectAllCommandsSafe', () => {
  const ddb = mockClient(DynamoDBDocumentClient);

  it('[NFR-006] passes when every recorded command is safe', async () => {
    ddb.reset();
    ddb.on(QueryCommand).resolves({ Items: [] });
    ddb.on(UpdateCommand).resolves({});
    const client = DynamoDBDocumentClient.from({});
    await client.send(
      new QueryCommand({
        TableName: 't',
        KeyConditionExpression: 'PK = :pk',
        ProjectionExpression: '#tz',
        ExpressionAttributeNames: { '#tz': 'timeZone' },
        ExpressionAttributeValues: { ':pk': 'x' },
      }),
    );
    expect(() => expectAllCommandsSafe(ddb)).not.toThrow();
  });

  it('[NFR-006] fails when a recorded command uses a bare reserved word', async () => {
    ddb.reset();
    ddb.on(QueryCommand).resolves({ Items: [] });
    const client = DynamoDBDocumentClient.from({});
    await client.send(
      new QueryCommand({
        TableName: 't',
        KeyConditionExpression: 'PK = :pk',
        ProjectionExpression: 'timeZone',
        ExpressionAttributeValues: { ':pk': 'x' },
      }),
    );
    expect(() => expectAllCommandsSafe(ddb)).toThrow(/timeZone/);
    ddb.reset();
  });
});
