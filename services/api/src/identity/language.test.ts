// Tests of PUT /v1/me/language [US-015] [FR-033] [FR-034].
import {
  AdminUpdateUserAttributesCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  SUB,
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import { putLanguage } from './language.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);
const handler = withPlatform(putLanguage);
const PATH = '/v1/me/language';
const POOL = 'eu-west-1_AbC123xyz';

const profile = (language: string) => ({
  PK: `USER#${SUB}`,
  SK: 'PROFILE',
  status: 'active',
  language,
  timeZone: 'Europe/Paris',
  mfaEnabled: false,
  createdAt: '2026-12-20T09:05:00.000Z',
});

const call = (body: unknown) =>
  handler(jwtEvent({ method: 'PUT', path: PATH, body: JSON.stringify(body) }), lambdaContext());

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  clearSessionCache();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.AUDIT_TABLE_NAME = 'audit';
  process.env.USER_POOL_ID = POOL;
  ddb.on(UpdateCommand).resolves({});
  ddb.on(PutCommand).resolves({});
  ddb.on(GetCommand).resolves({ Item: profile('en') });
  cognito.on(AdminUpdateUserAttributesCommand).resolves({});
});

describe('putLanguage', () => {
  it('[FR-034] [US-015] updates PROFILE.language and the Cognito locale, returns the snapshot', async () => {
    const res = asStructured(await call({ language: 'en' }));
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ sub: SUB, language: 'en' });
    const update = ddb.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(update?.Key).toEqual({ PK: `USER#${SUB}`, SK: 'PROFILE' });
    expect(update?.ExpressionAttributeValues?.[':l']).toBe('en');
    const cog = cognito.commandCalls(AdminUpdateUserAttributesCommand)[0]?.args[0].input;
    expect(cog?.UserPoolId).toBe(POOL);
    expect(cog?.Username).toBe(SUB);
    expect(JSON.stringify(cog?.UserAttributes)).toContain('en');
  });

  it('[FR-033] audits account.language.changed with the caller as actor and target', async () => {
    await call({ language: 'fr' });
    const item = ddb.commandCalls(PutCommand)[0]?.args[0].input;
    expect(item?.TableName).toBe('audit');
    expect(item?.Item).toMatchObject({
      action: 'account.language.changed',
      actorId: SUB,
      targetType: 'user',
      targetId: SUB,
    });
    expect(item?.Item?.correlationId).toBeTruthy();
  });

  it('[FR-033] is idempotent: the same language twice gives two 200 with the same snapshot', async () => {
    const a = await call({ language: 'en' });
    const b = await call({ language: 'en' });
    expect(asStructured(a).statusCode).toBe(200);
    expect(bodyOf(a)).toEqual(bodyOf(b));
  });

  it('[FR-033] drops the cached session so the next guarded request re-reads the profile', async () => {
    // Prime nothing: the call itself must not fail and must read the profile after the write.
    const order: string[] = [];
    ddb.on(UpdateCommand).callsFake(() => {
      order.push('update');
      return {};
    });
    ddb.on(GetCommand).callsFake(() => {
      order.push('get');
      return { Item: profile('fr') };
    });
    const res = await call({ language: 'fr' });
    expect(bodyOf(res)).toMatchObject({ language: 'fr' });
    expect(order.indexOf('update')).toBeLessThan(order.lastIndexOf('get'));
  });

  it.each([{ language: 'de' }, {}, { language: 'en', extra: 1 }, { language: 5 }])(
    '[FR-033] rejects an invalid body %j with 400 and writes nothing',
    async (body) => {
      const res = asStructured(await call(body));
      expect(res.statusCode).toBe(400);
      expect(bodyOf(res)).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
      expect(cognito.commandCalls(AdminUpdateUserAttributesCommand)).toHaveLength(0);
    },
  );

  it('[FR-033] rejects a non-JSON body with 400', async () => {
    const res = asStructured(
      await handler(jwtEvent({ method: 'PUT', path: PATH, body: '{oops' }), lambdaContext()),
    );
    expect(res.statusCode).toBe(400);
  });

  it('[NFR-009] answers 401 without a valid access token and writes nothing', async () => {
    const res = asStructured(
      await handler(
        jwtEvent({
          method: 'PUT',
          path: PATH,
          body: '{"language":"en"}',
          claims: accessClaims({ token_use: 'id' }),
        }),
        lambdaContext(),
      ),
    );
    expect(res.statusCode).toBe(401);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-034] answers 404 when the profile does not exist (conditional update fails)', async () => {
    const err = Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' });
    ddb.on(UpdateCommand).rejects(err);
    const res = asStructured(await call({ language: 'en' }));
    expect(res.statusCode).toBe(404);
    expect(cognito.commandCalls(AdminUpdateUserAttributesCommand)).toHaveLength(0);
  });

  it('[FR-034] answers 500 without leaking details when Cognito fails', async () => {
    cognito.on(AdminUpdateUserAttributesCommand).rejects(new Error('boom-secret'));
    const res = asStructured(await call({ language: 'en' }));
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(JSON.stringify(bodyOf(res))).not.toContain('boom-secret');
  });
});
