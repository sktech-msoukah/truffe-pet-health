// Tests of the passport routes [US-020] [US-021] [FR-050] [NFR-034].
import {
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
import { deletePassport, putPassport } from './passport.ts';
import { canceled, OTHER_SUB, PET_ID, petMeta } from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);

// Reserved-word guard (NFR-006): every command a test sent must keep names in ExpressionAttributeNames.
afterEach(() => expectAllCommandsSafe(ddb));
const put = withPlatform(putPassport);
const del = withPlatform(deletePassport);
const path = `/v1/pets/${PET_ID}/passport`;
let metaItem: Record<string, unknown>;
let today = 'Europe/Paris';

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
  today = 'Europe/Paris';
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
        ? { Item: { timeZone: today, homeCountry: 'FR' } }
        : input.Key.SK === 'META'
          ? { Item: metaItem }
          : {},
    );
  ddb.on(QueryCommand).resolves({ Items: [] });
  ddb.on(TransactWriteCommand).resolves({});
});

describe('PUT /v1/pets/{petId}/passport', () => {
  it('[FR-050] a 2019-05-10 passport is the legacy model, accepted until 2028-01-01', async () => {
    const res = asStructured(await putCall({ number: 'FR-250-1', issueDate: '2019-05-10' }));
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({
      passport: { number: 'FR-250-1', version: 1 },
      status: {
        model: 'legacy-577-2013',
        modelDerived: true,
        acceptance: 'accepted_transitional',
        until: '2028-01-01',
        provisional: true,
      },
    });
  });

  it('[FR-050] a 2026-06-02 passport follows the new model', async () => {
    const res = asStructured(await putCall({ number: 'FR-1', issueDate: '2026-06-02' }));
    expect(bodyOf(res)).toMatchObject({
      status: { model: 'reg-2026-705', acceptance: 'accepted' },
    });
  });

  it('[FR-050] the override wins over the derived model', async () => {
    const res = asStructured(
      await putCall({ number: 'FR-1', issueDate: '2026-06-02', modelOverride: 'older-unknown' }),
    );
    expect(bodyOf(res)).toMatchObject({
      status: { model: 'older-unknown', modelDerived: false, acceptance: 'undetermined' },
    });
  });

  it('[FR-050] keeps one passport per pet: a deterministic key guarded by attribute_not_exists', async () => {
    await putCall({ number: 'A' });
    await putCall({ number: 'B' });
    const first = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems![0]!;
    const second = ddb.commandCalls(TransactWriteCommand)[1]!.args[0].input.TransactItems![0]!;
    expect(first.Update!.Key).toEqual(second.Update!.Key);
    expect(first.Update!.ConditionExpression).toBe('attribute_not_exists(PK)');
  });

  it('[NFR-034] a second create without If-Match gives 409 with the current passport', async () => {
    ddb.on(TransactWriteCommand).rejects(
      canceled([
        {
          code: 'ConditionalCheckFailed',
          item: {
            SK: 'PASSPORT#X',
            number: 'A',
            issueDate: '2019-05-10',
            version: 2,
            updatedAt: '2026-12-01T10:00:00.000Z',
          },
        },
        { code: 'None' },
      ]),
    );
    const res = asStructured(await putCall({ number: 'B' }));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { passport: { version: 2 }, status: { model: 'legacy-577-2013' } } },
    });
  });

  it('[FR-050] refuses an issue date in the future', async () => {
    expect(asStructured(await putCall({ number: 'A', issueDate: '2999-01-01' })).statusCode).toBe(
      400,
    );
  });

  it('[FR-054] an archived pet is read-only; [US-022] another owner gets 404', async () => {
    metaItem = petMeta({ status: 'rehomed' });
    expect(asStructured(await putCall({ number: 'A' })).statusCode).toBe(409);
    metaItem = petMeta({ ownerId: OTHER_SUB });
    expect(asStructured(await putCall({ number: 'A' })).statusCode).toBe(404);
  });
});

describe('DELETE /v1/pets/{petId}/passport', () => {
  const delCall = (headers: Record<string, string>) =>
    call(del, { method: 'DELETE', path, pathParameters: { petId: PET_ID }, headers });

  it('[FR-050] removes the passport under If-Match', async () => {
    ddb
      .on(QueryCommand)
      .resolves({ Items: [{ PK: `PET#${PET_ID}`, SK: 'PASSPORT#X', version: 1 }] });
    const res = asStructured(await delCall({ 'if-match': '"v1"' }));
    expect(res.statusCode).toBe(204);
    expect(tx()[0]!.Delete!.Key).toEqual({ PK: `PET#${PET_ID}`, SK: 'PASSPORT#X' });
  });

  it('[FR-050] a pet without passport gives 404', async () => {
    expect(asStructured(await delCall({ 'if-match': '"v1"' })).statusCode).toBe(404);
  });
});
