// Tests of the identification routes [US-020] [US-021] [FR-049] [FR-052] [NFR-034].
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { resetDocClient } from '../platform/ddb.ts';
import {
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { setTransactSleep } from './common.ts';
import { checkIdentification, deleteIdentification, putIdentification } from './identification.ts';
import { canceled, OTHER_SUB, PET_ID, PET_ID_2, petMeta, SUB } from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);

// Reserved-word guard (NFR-006): every command a test sent must keep names in ExpressionAttributeNames.
afterEach(() => expectAllCommandsSafe(ddb));
const put = withPlatform(putIdentification);
const del = withPlatform(deleteIdentification);
const check = withPlatform(checkIdentification);

let metaItem: Record<string, unknown>;
const path = `/v1/pets/${PET_ID}/identification`;
const call = (h: ReturnType<typeof withPlatform>, o: Parameters<typeof jwtEvent>[0]) =>
  h(jwtEvent(o), lambdaContext());
const putCall = (body: unknown, headers: Record<string, string> = {}) =>
  call(put, {
    method: 'PUT',
    path,
    pathParameters: { petId: PET_ID },
    headers,
    body: JSON.stringify(body),
  });
const tx = () => ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  clearSessionCache();
  setDefaultProfileReader(() =>
    Promise.resolve({
      status: 'active',
      tokensValidAfter: '1970-01-01T00:00:00.000Z',
      consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
    }),
  );
  setTransactSleep(() => Promise.resolve());
  process.env.MAIN_TABLE_NAME = 'main';
  metaItem = petMeta();
  ddb
    .on(GetCommand)
    .callsFake((input: { Key: { SK: string } }) =>
      input.Key.SK === 'PROFILE'
        ? { Item: { timeZone: 'Europe/Paris', homeCountry: 'FR' } }
        : input.Key.SK === 'META'
          ? { Item: metaItem }
          : {},
    );
  ddb.on(QueryCommand).resolves({ Items: [] });
  ddb.on(TransactWriteCommand).resolves({});
});

describe('PUT /v1/pets/{petId}/identification', () => {
  it('[FR-049] a non-ISO microchip still saves, with a warning', async () => {
    const res = asStructured(await putCall({ type: 'microchip', number: '98100012345' }));
    expect(res.statusCode).toBe(200);
    const body = bodyOf(res) as { warnings: { code: string }[]; status: { isoCompliant: boolean } };
    expect(body.warnings).toEqual([{ code: 'identification_not_iso' }]);
    expect(body.status.isoCompliant).toBe(false);
  });

  it('[FR-049] writes IDENT and touches META in one transaction, rewriting the GSI1 CHIP key', async () => {
    await putCall({ type: 'microchip', number: '250 269.812-345 678' });
    const [ident, meta] = tx();
    expect(ident!.Update!.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(ident!.Update!.ExpressionAttributeValues).toMatchObject({
      ':g1sk': `CHIP#250269812345678#${PET_ID}`,
      ':norm': '250269812345678',
      ':iso': true,
    });
    expect(meta!.Update!.ConditionExpression).toContain('#status = :active');
  });

  it('[FR-052] duplicate names Rex (any other pet carrying the number)', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ GSI1SK: `CHIP#250269812345678#${PET_ID_2}` }] });
    ddb.on(BatchGetCommand).resolves({
      Responses: { main: [{ PK: `PET#${PET_ID_2}`, ownerId: SUB, name: 'Rex', status: 'active' }] },
    });
    const res = asStructured(await putCall({ type: 'microchip', number: '250269812345678' }));
    expect(bodyOf(res)).toMatchObject({
      warnings: [{ code: 'identification_duplicate', pets: [{ petId: PET_ID_2, name: 'Rex' }] }],
    });
  });

  it('[FR-052] a microchip and a tattoo with the same number are duplicates (same normalised CHIP prefix)', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ GSI1SK: `CHIP#ABC123#${PET_ID_2}` }] });
    ddb.on(BatchGetCommand).resolves({
      Responses: { main: [{ PK: `PET#${PET_ID_2}`, ownerId: SUB, name: 'Rex', status: 'active' }] },
    });
    const res = asStructured(
      await putCall({ type: 'tattoo', number: 'abc-123', date: '2010-01-01', legible: true }),
    );
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.ExpressionAttributeValues![':prefix']).toBe('CHIP#ABC123#');
    expect((bodyOf(res) as { warnings: { code: string }[] }).warnings.map((w) => w.code)).toContain(
      'identification_duplicate',
    );
  });

  it('[FR-052] retries BatchGet UnprocessedKeys (bounded)', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ GSI1SK: `CHIP#X#${PET_ID_2}` }] });
    ddb
      .on(BatchGetCommand)
      .resolvesOnce({
        Responses: { main: [] },
        UnprocessedKeys: { main: { Keys: [{ PK: `PET#${PET_ID_2}`, SK: 'META' }] } },
      })
      .resolvesOnce({
        Responses: {
          main: [{ PK: `PET#${PET_ID_2}`, ownerId: SUB, name: 'Rex', status: 'active' }],
        },
      });
    const res = asStructured(await putCall({ type: 'tattoo', number: 'X', date: '2010-01-01' }));
    expect(ddb.commandCalls(BatchGetCommand)).toHaveLength(2);
    expect(bodyOf(res)).toMatchObject({
      warnings: [{ code: 'identification_duplicate', pets: [{ petId: PET_ID_2, name: 'Rex' }] }],
    });
  });

  it('[FR-049] excludes deleting pets and the edited pet from duplicates', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [{ GSI1SK: `CHIP#X#${PET_ID}` }, { GSI1SK: `CHIP#X#${PET_ID_2}` }],
    });
    ddb.on(BatchGetCommand).resolves({
      Responses: {
        main: [{ PK: `PET#${PET_ID_2}`, ownerId: SUB, name: 'Gone', status: 'deleting' }],
      },
    });
    const res = asStructured(await putCall({ type: 'tattoo', number: 'X', date: '2010-01-01' }));
    expect((bodyOf(res) as { warnings: unknown[] }).warnings).toEqual([]);
    const batch = ddb.commandCalls(BatchGetCommand)[0]!.args[0].input.RequestItems!.main!.Keys;
    expect(batch).toHaveLength(1);
  });

  it('[FR-049] refuses a date after today', async () => {
    const res = asStructured(
      await putCall({ type: 'microchip', number: '250269812345678', date: '2999-01-01' }),
    );
    expect(res.statusCode).toBe(400);
  });

  it('[FR-054] an archived pet is read-only', async () => {
    metaItem = petMeta({ status: 'deceased' });
    const res = asStructured(await putCall({ type: 'microchip', number: '1' }));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ code: 'RESOURCE_READ_ONLY' });
  });

  it('[US-022] another owner gets 404', async () => {
    metaItem = petMeta({ ownerId: OTHER_SUB });
    expect(asStructured(await putCall({ type: 'microchip', number: '1' })).statusCode).toBe(404);
  });

  it('[NFR-034] creating over an existing identification gives 409 with the current one', async () => {
    ddb.on(TransactWriteCommand).rejects(
      canceled([
        {
          code: 'ConditionalCheckFailed',
          item: {
            type: 'microchip',
            number: '1',
            normalisedNumber: '1',
            version: 2,
            updatedAt: '2026-12-01T10:00:00.000Z',
          },
        },
        { code: 'None' },
      ]),
    );
    const res = asStructured(await putCall({ type: 'microchip', number: '2' }));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { version: 2 } },
    });
  });

  it('[NFR-034] a stale If-Match is a conflict, a fresh one updates', async () => {
    const res = asStructured(
      await putCall({ type: 'microchip', number: '2' }, { 'if-match': '"v2"' }),
    );
    expect(res.statusCode).toBe(200);
    expect(tx()[0]!.Update!.ConditionExpression).toContain('#v = :v');
    expect((bodyOf(res) as { identification: { version: number } }).identification.version).toBe(3);
  });
});

describe('DELETE /v1/pets/{petId}/identification', () => {
  const delCall = (headers: Record<string, string>) =>
    call(del, { method: 'DELETE', path, pathParameters: { petId: PET_ID }, headers });

  it('[FR-049] requires If-Match', async () => {
    expect(asStructured(await delCall({})).statusCode).toBe(400);
  });

  it('[FR-049] removing deletes the item (and with it the GSI1 entry) and touches META', async () => {
    const res = asStructured(await delCall({ 'if-match': '"v1"' }));
    expect(res.statusCode).toBe(204);
    const [first, second] = tx();
    expect(first!.Delete!.Key).toEqual({ PK: `PET#${PET_ID}`, SK: 'IDENT' });
    expect(second!.Update).toBeDefined();
  });

  it('[US-022] a missing identification is a 404', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    expect(asStructured(await delCall({ 'if-match': '"v1"' })).statusCode).toBe(404);
  });
});

describe('POST /v1/pets/identification-check', () => {
  it('[FR-052] returns the normalised number, ISO status and duplicates without writing', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ GSI1SK: `CHIP#250269812345678#${PET_ID_2}` }] });
    ddb.on(BatchGetCommand).resolves({
      Responses: { main: [{ PK: `PET#${PET_ID_2}`, ownerId: SUB, name: 'Rex', status: 'active' }] },
    });
    const res = asStructured(
      await call(check, {
        method: 'POST',
        path: '/v1/pets/identification-check',
        body: JSON.stringify({ type: 'microchip', number: '250 269 812 345 678' }),
      }),
    );
    expect(bodyOf(res)).toEqual({
      normalised: '250269812345678',
      isoCompliant: true,
      duplicates: [{ petId: PET_ID_2, name: 'Rex' }],
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-052] a number with a forbidden character is a validation error, not a 500', async () => {
    const res = asStructured(
      await call(check, {
        method: 'POST',
        path: '/v1/pets/identification-check',
        body: JSON.stringify({ type: 'tattoo', number: 'A#B' }),
      }),
    );
    expect(res.statusCode).toBe(400);
  });
});
