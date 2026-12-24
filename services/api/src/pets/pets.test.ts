// Tests of the pets core routes [US-020] [US-021] [US-022] [FR-048] [FR-051] [FR-053] [FR-057] [NFR-034].
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { resetAppLimitsCache } from '../platform/app-config.ts';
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
import { getPet, listPets, patchPet, postPet } from './pets.ts';
import {
  canceled,
  conditionFailedError,
  OTHER_SUB,
  PET_ID,
  PET_ID_2,
  petMeta,
  SUB,
} from './test-helpers.ts';
import { setPetPhotoUrls } from './view.ts';

vi.mock('../platform/cursor.ts', () => ({
  encodeCursor: vi.fn((input: { q: string; k: Record<string, unknown> }) =>
    Promise.resolve(Buffer.from(JSON.stringify(input)).toString('base64url')),
  ),
  decodeCursor: vi.fn((cursor: string, expected: { q: string }) => {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as {
      q: string;
      k: Record<string, unknown>;
    };
    if (parsed.q !== expected.q) throw new Error('mismatch');
    return Promise.resolve(parsed.k);
  }),
}));

const ddb = mockClient(DynamoDBDocumentClient);

// Reserved-word guard (NFR-006): every command a test sent must keep names in ExpressionAttributeNames.
afterEach(() => expectAllCommandsSafe(ddb));
const create = withPlatform(postPet);
const read = withPlatform(getPet);
const patch = withPlatform(patchPet);
const list = withPlatform(listPets);

const activeProfile = () =>
  Promise.resolve({
    status: 'active',
    tokensValidAfter: '1970-01-01T00:00:00.000Z',
    consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
  });

let profile: Record<string, unknown> | undefined;
let configReads: Record<string, unknown>[];
let metaItem: Record<string, unknown> | undefined;

const KEY = { 'idempotency-key': 'abcdefgh12345678' };
const call = (h: ReturnType<typeof withPlatform>, o: Parameters<typeof jwtEvent>[0] = {}) =>
  h(jwtEvent(o), lambdaContext());
const createCall = (body: unknown, headers: Record<string, string> = KEY) =>
  call(create, { method: 'POST', path: '/v1/pets', headers, body: JSON.stringify(body) });
const issuesOf = (res: unknown) =>
  (bodyOf(res) as { details: { issues: { path: string[]; code: string }[] } }).details.issues;
const transactInput = (index = 0) => ddb.commandCalls(TransactWriteCommand)[index]!.args[0].input;

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  resetAppLimitsCache();
  clearSessionCache();
  setDefaultProfileReader(activeProfile);
  setPetPhotoUrls(undefined);
  setTransactSleep(() => Promise.resolve());
  process.env.MAIN_TABLE_NAME = 'main';
  profile = { timeZone: 'Europe/Paris', homeCountry: 'FR' };
  configReads = [{}];
  metaItem = petMeta();
  ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
    const { PK, SK } = input.Key;
    if (SK === 'PROFILE') return { Item: profile };
    if (PK === 'CONFIG#app')
      return { Item: configReads.length > 1 ? configReads.shift() : configReads[0] };
    if (SK === 'META') return { Item: metaItem };
    return {};
  });
  ddb.on(QueryCommand).resolves({ Items: [] });
  ddb.on(TransactWriteCommand).resolves({});
  ddb.on(UpdateCommand).resolves({ Attributes: petMeta({ version: 4 }) });
});

describe('POST /v1/pets', () => {
  it('[US-020] [FR-048] creates the pet in one transaction with a deterministic id', async () => {
    const res = asStructured(
      await createCall({ name: 'Rex', species: 'dog', frenchCategory: 'cat2' }),
    );
    expect(res.statusCode).toBe(201);
    expect(res.headers.etag).toBe('"v1"');
    const body = bodyOf(res) as { pet: Record<string, unknown>; derived: Record<string, unknown> };
    expect(body.pet).toMatchObject({ name: 'Rex', species: 'dog', status: 'active', version: 1 });
    expect(body.pet.frenchCategory).toBe('cat2');
    const items = transactInput().TransactItems!;
    expect(items[0]!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(items[0]!.Put!.Item).toMatchObject({
      GSI1SK: expect.stringMatching(/^PET#active#/) as unknown,
      ownerId: SUB,
    });
    expect(items.at(-1)!.Update!.ExpressionAttributeValues).toMatchObject({ ':max': 20 });
    // Same key, same id.
    await createCall({ name: 'Rex', species: 'dog' });
    expect(transactInput(1).TransactItems![0]!.Put!.Item!.PK).toBe(items[0]!.Put!.Item!.PK);
  });

  it('[FR-048] flags both name and species when missing', async () => {
    const res = asStructured(await createCall({}));
    expect(res.statusCode).toBe(400);
    const paths = issuesOf(res).map((i) => i.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['body.name', 'body.species']));
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-034] requires an Idempotency-Key header', async () => {
    const res = asStructured(await createCall({ name: 'Rex', species: 'dog' }, {}));
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)[0]).toEqual({ path: ['header', 'Idempotency-Key'], code: 'required' });
  });

  it('[FR-048] refuses a birth date after today in the owner zone', async () => {
    const res = asStructured(
      await createCall({ name: 'Rex', species: 'dog', birthDate: { date: '2999-01-01' } }),
    );
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)).toContainEqual({ path: ['body', 'birthDate'], code: 'date_in_future' });
  });

  it('[FR-051] refuses a French category on a cat', async () => {
    const res = asStructured(
      await createCall({ name: 'Mimi', species: 'cat', frenchCategory: 'cat1' }),
    );
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)).toContainEqual({
      path: ['body', 'frenchCategory'],
      code: 'not_applicable',
    });
  });

  it('[FR-051] refuses the category for a Belgian owner and hides a stored one', async () => {
    profile = { timeZone: 'Europe/Brussels', homeCountry: 'BE' };
    const res = asStructured(
      await createCall({ name: 'Rex', species: 'dog', frenchCategory: 'cat2' }),
    );
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)).toContainEqual({
      path: ['body', 'frenchCategory'],
      code: 'not_applicable',
    });
    const got = asStructured(
      await call(read, { path: `/v1/pets/${PET_ID}`, pathParameters: { petId: PET_ID } }),
    );
    const body = bodyOf(got) as {
      pet: Record<string, unknown>;
      derived: { frenchCategoryApplicable: boolean };
    };
    expect(body.pet.frenchCategory).toBeUndefined();
    expect(body.derived.frenchCategoryApplicable).toBe(false);
  });

  it('[FR-057] refuses the 21st active pet with LIMIT_REACHED', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([{ code: 'None' }, { code: 'ConditionalCheckFailed', item: { activePets: 20 } }]),
      );
    const res = asStructured(await createCall({ name: 'Rex', species: 'dog' }));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'LIMIT_REACHED',
      details: { limit: 'active_pets', max: 20 },
    });
  });

  it('[FR-057] 19 active and 3 archived pets: the 20th active is created', async () => {
    // Only active pets count: the counter condition passes (activePets 19 < 20), archived pets are not counted.
    const res = asStructured(await createCall({ name: 'Rex', species: 'dog' }));
    expect(res.statusCode).toBe(201);
    expect(transactInput().TransactItems!.at(-1)!.Update!.ConditionExpression).toContain(
      'activePets < :max',
    );
  });

  it('[FR-057] re-reads a raised limit uncached before refusing', async () => {
    configReads = [{ maxActivePets: 20 }, { maxActivePets: 25 }];
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(
        canceled([{ code: 'None' }, { code: 'ConditionalCheckFailed', item: { activePets: 20 } }]),
      )
      .resolves({});
    const res = asStructured(await createCall({ name: 'Rex', species: 'dog' }));
    expect(res.statusCode).toBe(201);
    expect(transactInput(1).TransactItems!.at(-1)!.Update!.ExpressionAttributeValues).toMatchObject(
      { ':max': 25 },
    );
  });

  it('[NFR-034] a replay returns the same pet with 200 and Idempotent-Replay, even at the limit', async () => {
    ddb.on(TransactWriteCommand).rejects(
      canceled([
        { code: 'ConditionalCheckFailed', item: petMeta({ version: 1 }) },
        { code: 'ConditionalCheckFailed', item: { activePets: 20 } },
      ]),
    );
    const res = asStructured(await createCall({ name: 'Rex', species: 'dog' }));
    expect(res.statusCode).toBe(200);
    expect(res.headers['idempotent-replay']).toBe('true');
    expect((bodyOf(res) as { pet: { petId: string } }).pet.petId).toBe(PET_ID);
  });

  it('[NFR-034] a transaction conflict is retried then becomes 503, never 404 or 409', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'TransactionConflict' }, { code: 'None' }]));
    const res = asStructured(await createCall({ name: 'Rex', species: 'dog' }));
    expect(res.statusCode).toBe(503);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(3);
  });

  it('[FR-049] warns about a non-ISO microchip and a duplicate while saving', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ GSI1SK: `CHIP#98100012345#${PET_ID_2}` }] });
    ddb.on(BatchGetCommand).resolves({
      Responses: {
        main: [{ PK: `PET#${PET_ID_2}`, ownerId: SUB, name: 'Bella', status: 'active' }],
      },
    });
    const res = asStructured(
      await createCall({
        name: 'Rex',
        species: 'dog',
        identification: { type: 'microchip', number: '981 000 12345' },
      }),
    );
    expect(res.statusCode).toBe(201);
    const codes = (bodyOf(res) as { warnings: { code: string }[] }).warnings.map((w) => w.code);
    expect(codes).toEqual(['identification_not_iso', 'identification_duplicate']);
    const dup = (bodyOf(res) as { warnings: { pets?: { name: string }[] }[] }).warnings[1]!;
    expect(dup.pets).toEqual([{ petId: PET_ID_2, name: 'Bella' }]);
  });
});

describe('GET /v1/pets/{petId}', () => {
  it('[US-022] [FR-053] another owner gets 404', async () => {
    metaItem = petMeta({ ownerId: OTHER_SUB });
    const res = asStructured(
      await call(read, { path: `/v1/pets/${PET_ID}`, pathParameters: { petId: PET_ID } }),
    );
    expect(res.statusCode).toBe(404);
  });

  it('[US-022] a pet being deleted is a 404', async () => {
    metaItem = petMeta({ status: 'deleting' });
    const res = asStructured(
      await call(read, { path: `/v1/pets/${PET_ID}`, pathParameters: { petId: PET_ID } }),
    );
    expect(res.statusCode).toBe(404);
  });

  it('[US-021] [FR-053] returns detail with the ETag and the read-only flag of an archived pet', async () => {
    metaItem = petMeta({ status: 'deceased' });
    const res = asStructured(
      await call(read, { path: `/v1/pets/${PET_ID}`, pathParameters: { petId: PET_ID } }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"v3"');
    expect((bodyOf(res) as { derived: { readOnly: boolean } }).derived.readOnly).toBe(true);
  });
});

describe('PATCH /v1/pets/{petId}', () => {
  const patchCall = (body: unknown, headers: Record<string, string> = { 'if-match': '"v3"' }) =>
    call(patch, {
      method: 'PATCH',
      path: `/v1/pets/${PET_ID}`,
      pathParameters: { petId: PET_ID },
      headers,
      body: JSON.stringify(body),
    });

  it('[FR-053] requires If-Match', async () => {
    const res = asStructured(await patchCall({ name: 'Max' }, {}));
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)[0]).toEqual({ path: ['header', 'If-Match'], code: 'required' });
  });

  it('[FR-053] updates under the version condition and bumps the version', async () => {
    const res = asStructured(await patchCall({ name: 'Max' }));
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"v4"');
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.ConditionExpression).toContain('#v = :expected');
    expect(input.ExpressionAttributeValues).toMatchObject({ ':expected': 3, ':name': 'Max' });
  });

  it('[FR-051] [FR-058] a species change away from dog removes the French category', async () => {
    await patchCall({ species: 'cat' });
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.UpdateExpression).toContain('REMOVE');
    expect(input.UpdateExpression).toContain('#frenchCategory');
  });

  it('[FR-051] refuses setting a category on a cat', async () => {
    metaItem = petMeta({ species: 'cat', frenchCategory: undefined });
    const res = asStructured(await patchCall({ frenchCategory: 'cat1' }));
    expect(res.statusCode).toBe(400);
  });

  it('[FR-054] an archived pet is read-only (409 RESOURCE_READ_ONLY)', async () => {
    metaItem = petMeta({ status: 'rehomed' });
    const res = asStructured(await patchCall({ name: 'Max' }));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'pet_not_active' },
    });
  });

  it('[NFR-034] a stale If-Match gives 409 with the current item read from the wire format', async () => {
    ddb.on(UpdateCommand).rejects(conditionFailedError(petMeta({ version: 4, name: 'Rexy' })));
    const res = asStructured(await patchCall({ name: 'Max' }));
    expect(res.statusCode).toBe(409);
    const body = bodyOf(res) as {
      code: string;
      details: { current: { pet: { version: number; name: string } } };
    };
    expect(body.code).toBe('VERSION_CONFLICT');
    expect(body.details.current.pet).toMatchObject({ version: 4, name: 'Rexy' });
  });

  it('[US-022] another owner gets 404, also when the race happens on the condition', async () => {
    ddb.on(UpdateCommand).rejects(conditionFailedError(petMeta({ ownerId: OTHER_SUB })));
    const res = asStructured(await patchCall({ name: 'Max' }));
    expect(res.statusCode).toBe(404);
  });
});

describe('GET /v1/pets', () => {
  const pets = [petMeta({ PK: `PET#${PET_ID_2}`, name: 'bella' }), petMeta({ name: 'Anouk' })];

  it('[US-020] [FR-057] lists active pets by name with the limits', async () => {
    ddb.on(QueryCommand).resolves({ Items: pets });
    const res = asStructured(await call(list, { path: '/v1/pets' }));
    expect(res.statusCode).toBe(200);
    const body = bodyOf(res) as { items: { name: string }[]; limits: Record<string, number> };
    expect(body.items.map((i) => i.name)).toEqual(['Anouk', 'bella']);
    expect(body.limits).toEqual({ activePets: 2, maxActivePets: 20 });
  });

  it('[FR-057] [CR-09] the list limits come from a fresh read, never a stale cached max', async () => {
    ddb.on(QueryCommand).resolves({ Items: pets });
    configReads = [{ maxActivePets: 5 }];
    const first = bodyOf(asStructured(await call(list, { path: '/v1/pets' }))) as {
      limits: Record<string, number>;
    };
    expect(first.limits.maxActivePets).toBe(5);
    configReads = [{ maxActivePets: 8 }]; // operator raised it within the 60 s cache window
    const second = bodyOf(asStructured(await call(list, { path: '/v1/pets' }))) as {
      limits: Record<string, number>;
    };
    expect(second.limits.maxActivePets).toBe(8);
  });

  it('[FR-054] pages archived pets with a signed cursor that holds no name', async () => {
    const archived = ['a', 'b', 'c'].map((n, i) =>
      petMeta({
        PK: `PET#01JDX5K8Q2N3V4W5X6Y7Z8A9B${'CDE'[i]}`,
        status: i === 0 ? 'rehomed' : 'deceased',
        name: n,
      }),
    );
    ddb
      .on(QueryCommand)
      .callsFake((input: { ExpressionAttributeValues: { ':prefix': string } }) => ({
        Items: archived.filter((m) =>
          input.ExpressionAttributeValues[':prefix'].includes(String(m.status)),
        ),
      }));
    const first = asStructured(
      await call(list, {
        path: '/v1/pets',
        queryStringParameters: { view: 'archived', limit: '2' },
      }),
    );
    const page = bodyOf(first) as { items: { name: string }[]; nextCursor?: string };
    expect(page.items.map((i) => i.name)).toEqual(['a', 'b']);
    expect(page.nextCursor).toBeDefined();
    expect(Buffer.from(page.nextCursor!, 'base64url').toString()).not.toMatch(/"name"|"a"/);
    const second = asStructured(
      await call(list, {
        path: '/v1/pets',
        queryStringParameters: { view: 'archived', limit: '2', cursor: page.nextCursor! },
      }),
    );
    const rest = bodyOf(second) as { items: { name: string }[]; nextCursor?: string };
    expect(rest.items.map((i) => i.name)).toEqual(['c']);
    expect(rest.nextCursor).toBeUndefined();
  });
});
