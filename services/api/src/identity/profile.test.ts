// Tests of profile.ts (data-model.md 001-C / 001-F) [FR-003] [FR-034].
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  CognitoIdentityProviderClient,
  AdminUpdateUserAttributesCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  DynamoDBDocumentClient,
  GetCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { NotFoundError } from '../platform/errors.ts';
import {
  bumpTokensValidAfter,
  createProfileWithConsents,
  getPendingSignUp,
  getProfile,
  setLanguage,
  setMfaEnabled,
  type PendingSignUpItem,
} from './profile.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);

const SUB = '5f0c1a2b-0000-4000-8000-000000005f60';
const HMAC = '9b1d0ce4';
const NOW = '2026-12-20T09:05:00.000Z';
const ACCEPTED = '2026-12-20T09:00:00.100Z';

const pending: PendingSignUpItem = {
  language: 'fr',
  timeZone: 'Europe/Paris',
  consents: {
    terms: { seq: 1, versionLabel: '1', lang: 'fr' },
    privacy: { seq: 2, versionLabel: '2', lang: 'fr' },
    age15: { seq: 1 },
  },
  nonce: 'n0nce',
  nonceIssuedAt: ACCEPTED,
  acceptedAt: ACCEPTED,
};

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('createProfileWithConsents', () => {
  it('[FR-003] writes PROFILE (not-exists), 3 consents with the original acceptedAt, and deletes SIGNUP in one transaction', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const r = await createProfileWithConsents({ sub: SUB, emailHmac: HMAC, pending, now: NOW });
    expect(r).toBe('created');
    const items = ddb.commandCalls(TransactWriteCommand)[0]?.args[0].input.TransactItems ?? [];
    expect(items).toHaveLength(6);
    const profile = items[0]?.Put;
    expect(profile?.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(profile?.Item).toMatchObject({
      PK: `USER#${SUB}`,
      SK: 'PROFILE',
      GSI2PK: `EMAIL#${HMAC}`,
      GSI2SK: 'PROFILE',
      status: 'active',
      emailVerified: true,
      language: 'fr',
      timeZone: 'Europe/Paris',
      homeCountry: 'FR',
      mfaEnabled: false,
      tokensValidAfter: NOW,
      version: 1,
      consents: { terms: { seq: 1, at: ACCEPTED }, privacy: { seq: 2, at: ACCEPTED } },
    });
    const consents = items.slice(1, 4).map((i) => i.Put?.Item);
    expect(consents.map((c) => (c as { docType?: unknown } | undefined)?.docType)).toEqual([
      'terms',
      'privacy',
      'age15',
    ]);
    for (const c of consents) {
      expect(c).toMatchObject({
        source: 'sign-up',
        acceptedAt: ACCEPTED,
        entityType: 'ConsentRecord',
      });
    }
    expect(consents[2]?.SK).toBe(`CONSENT#age15#${ACCEPTED}`);
    expect(items[5]?.Delete?.Key).toEqual({ PK: `SIGNUP#${HMAC}`, SK: 'SIGNUP' });
  });

  it('[FR-003] [CL-19] first-sign-in: source recorded, no SIGNUP delete, mfaEnabled from Cognito', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await createProfileWithConsents({
      sub: SUB,
      emailHmac: HMAC,
      pending,
      now: NOW,
      source: 'first-sign-in',
      pendingKey: null,
      mfaEnabled: true,
    });
    const items = ddb.commandCalls(TransactWriteCommand)[0]?.args[0].input.TransactItems ?? [];
    expect(items).toHaveLength(5);
    expect(items.some((i) => i.Delete !== undefined)).toBe(false);
    expect(items[0]?.Put?.Item).toMatchObject({ mfaEnabled: true });
    for (const i of items.slice(1, 4))
      expect(i.Put?.Item).toMatchObject({ source: 'first-sign-in' });
  });

  it('[FR-215] [CL-13] the ACTIVITY item is an unconditional Update upsert with if_not_exists (F-01)', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await createProfileWithConsents({ sub: SUB, emailHmac: HMAC, pending, now: NOW });
    const items = ddb.commandCalls(TransactWriteCommand)[0]?.args[0].input.TransactItems ?? [];
    const update = items.find((i) => i.Update !== undefined)?.Update;
    expect(update?.Key).toEqual({ PK: `USER#${SUB}`, SK: 'ACTIVITY' });
    expect(update?.ConditionExpression).toBeUndefined();
    expect(update?.UpdateExpression).toContain('lastSignInAt = if_not_exists(lastSignInAt, :now)');
    expect(update?.UpdateExpression).toContain('#gsi2pk = if_not_exists(#gsi2pk, :gsi2pk)');
    expect(update?.UpdateExpression).toContain('#gsi2sk = if_not_exists(#gsi2sk, :gsi2sk)');
    expect(update?.ExpressionAttributeValues).toMatchObject({
      ':et': 'UserActivity',
      ':now': NOW,
      ':gsi2pk': `INACTIVE#${NOW.slice(0, 7)}`,
      ':gsi2sk': SUB,
    });
  });

  it('[FR-003] defaults the time zone to Europe/Paris', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const { timeZone: _tz, ...rest } = pending;
    await createProfileWithConsents({ sub: SUB, emailHmac: HMAC, pending: rest, now: NOW });
    const item =
      ddb.commandCalls(TransactWriteCommand)[0]?.args[0].input.TransactItems?.[0]?.Put?.Item;
    expect(item?.timeZone).toBe('Europe/Paris');
  });

  it('[FR-003] is idempotent: an existing profile returns "exists" without throwing', async () => {
    ddb.on(TransactWriteCommand).rejects(
      new TransactionCanceledException({
        message: 'cancelled',
        $metadata: {},
        CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }],
      }),
    );
    await expect(
      createProfileWithConsents({ sub: SUB, emailHmac: HMAC, pending, now: NOW }),
    ).resolves.toBe('exists');
  });

  it('[FR-003] rethrows other transaction failures', async () => {
    ddb.on(TransactWriteCommand).rejects(
      new TransactionCanceledException({
        message: 'cancelled',
        $metadata: {},
        CancellationReasons: [{ Code: 'TransactionConflict' }],
      }),
    );
    await expect(
      createProfileWithConsents({ sub: SUB, emailHmac: HMAC, pending, now: NOW }),
    ).rejects.toBeInstanceOf(TransactionCanceledException);
    ddb.on(TransactWriteCommand).rejects(new Error('boom'));
    await expect(
      createProfileWithConsents({ sub: SUB, emailHmac: HMAC, pending, now: NOW }),
    ).rejects.toThrow('boom');
  });
});

describe('reads', () => {
  it('[FR-003] getProfile reads USER#/PROFILE consistently', async () => {
    ddb.on(GetCommand).resolves({ Item: { PK: `USER#${SUB}`, SK: 'PROFILE', language: 'en' } });
    expect((await getProfile(SUB))?.language).toBe('en');
    expect(ddb.commandCalls(GetCommand)[0]?.args[0].input).toMatchObject({
      Key: { PK: `USER#${SUB}`, SK: 'PROFILE' },
      ConsistentRead: true,
    });
  });

  it('[FR-003] getProfile returns undefined when absent', async () => {
    ddb.on(GetCommand).resolves({});
    expect(await getProfile(SUB)).toBeUndefined();
  });

  it('[FR-003] getPendingSignUp reads SIGNUP#<hmac> consistently', async () => {
    ddb.on(GetCommand).resolves({ Item: pending });
    expect(await getPendingSignUp(HMAC)).toEqual(pending);
    expect(ddb.commandCalls(GetCommand)[0]?.args[0].input.Key).toEqual({
      PK: `SIGNUP#${HMAC}`,
      SK: 'SIGNUP',
    });
  });

  it('[FR-003] getPendingSignUp treats an item past expiresAt as absent (lazy TTL)', async () => {
    ddb
      .on(GetCommand)
      .resolves({ Item: { ...pending, expiresAt: Math.floor(Date.now() / 1000) - 10 } });
    expect(await getPendingSignUp(HMAC)).toBeUndefined();
    const future = { ...pending, expiresAt: Math.floor(Date.now() / 1000) + 600 };
    ddb.on(GetCommand).resolves({ Item: future });
    expect(await getPendingSignUp(HMAC)).toEqual(future);
  });
});

describe('profile updates', () => {
  it('[FR-009] bumpTokensValidAfter sets the instant and increments version, only on an existing profile', async () => {
    ddb.on(UpdateCommand).resolves({});
    const at = await bumpTokensValidAfter(SUB);
    const input = ddb.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(input?.UpdateExpression).toContain('tokensValidAfter = :t');
    expect(input?.UpdateExpression).toContain('ADD #v :one');
    expect(input?.ConditionExpression).toBe('attribute_exists(PK)');
    expect(input?.ExpressionAttributeValues?.[':t']).toBe(at);
  });

  it('[FR-009] a missing profile maps to NotFoundError', async () => {
    const err = new Error('x');
    err.name = 'ConditionalCheckFailedException';
    ddb.on(UpdateCommand).rejects(err);
    await expect(bumpTokensValidAfter(SUB)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-009] other update errors are rethrown', async () => {
    ddb.on(UpdateCommand).rejects(new Error('throttled'));
    await expect(setMfaEnabled(SUB, true)).rejects.toThrow('throttled');
  });

  it('[FR-015] setMfaEnabled writes the flag', async () => {
    ddb.on(UpdateCommand).resolves({});
    await setMfaEnabled(SUB, true);
    expect(
      ddb.commandCalls(UpdateCommand)[0]?.args[0].input.ExpressionAttributeValues?.[':m'],
    ).toBe(true);
  });

  it('[FR-014] [CL-18] setMfaEnabled(true) removes mfaResetAt, setMfaEnabled(false) does not', async () => {
    ddb.on(UpdateCommand).resolves({});
    await setMfaEnabled(SUB, true);
    await setMfaEnabled(SUB, false);
    const [on, off] = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input.UpdateExpression);
    expect(on).toContain('REMOVE mfaResetAt');
    expect(off).not.toContain('REMOVE');
  });

  it('[FR-034] setLanguage updates PROFILE then the Cognito locale attribute', async () => {
    ddb.on(UpdateCommand).resolves({});
    cognito.on(AdminUpdateUserAttributesCommand).resolves({});
    await setLanguage('eu-west-1_pool', SUB, 'en');
    const upd = ddb.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(upd?.ExpressionAttributeNames).toMatchObject({ '#lang': 'language' });
    expect(upd?.ExpressionAttributeValues?.[':l']).toBe('en');
    expect(cognito.commandCalls(AdminUpdateUserAttributesCommand)[0]?.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_pool',
      Username: SUB,
      UserAttributes: [{ Name: 'locale', Value: 'en' }],
    });
  });

  it('[FR-034] setLanguage does not touch Cognito when the profile is missing', async () => {
    const err = new Error('x');
    err.name = 'ConditionalCheckFailedException';
    ddb.on(UpdateCommand).rejects(err);
    await expect(setLanguage('p', SUB, 'fr')).rejects.toBeInstanceOf(NotFoundError);
    expect(cognito.commandCalls(AdminUpdateUserAttributesCommand)).toHaveLength(0);
  });
});
