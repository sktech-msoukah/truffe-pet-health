// Tests of the account metadata read [US-065] [FR-191] [NFR-010] (CL-17).
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { UserMetadataSchema } from '@truffe-pet-health/shared/api/admin';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TARGET, freshWorld, installWorld, type World } from './fixtures.test-helpers.ts';
import { quotaMonthOf } from '../imports/quota.ts';
import { getUserMetadata, loadUser } from './user-metadata.ts';

const thisMonth = (): string => quotaMonthOf('Europe/Paris', new Date());

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);
let world: World;

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  world = freshWorld();
  installWorld(ddb, cognito, world);
});

describe('loadUser', () => {
  it('[FR-191] returns the strict metadata view with defaults (quota 20, counts 0)', async () => {
    const meta = await getUserMetadata(TARGET);
    expect(UserMetadataSchema.parse(meta)).toEqual(meta);
    expect(meta).toMatchObject({
      userId: TARGET,
      createdAt: '2026-01-02T03:04:05.000Z',
      verification: 'confirmed',
      lastSignInAt: null,
      status: 'active',
      counts: { pets: 0, documents: 0, imports: 0 },
      quota: { used: 0, limit: 20, month: thisMonth() },
      emailDeliveryStatus: 'delivering',
      mfaEnabled: true,
      roles: [],
    });
    expect(JSON.stringify(meta)).not.toContain('@');
  });

  it('[FR-191] reads counters, activity, quota, the CONFIG#ai limit and suppression', async () => {
    world.items.PROFILE = { status: 'active', emailDeliveryStatus: 'suppressed', language: 'fr' };
    world.items.COUNTERS = { activePets: 2, documents: 12, imports: 3 };
    world.items.ACTIVITY = { lastSignInAt: '2026-12-01T10:00:00.000Z' };
    world.items.QUOTA = { importsCounted: 4 };
    world.items.CURRENT = { monthlyImportQuota: 30 };
    world.targetGroups = ['support', 'unknown-group'];
    const { metadata, language } = await loadUser(TARGET);
    expect(metadata).toMatchObject({
      counts: { pets: 2, documents: 12, imports: 3 },
      quota: { used: 4, limit: 30 },
      lastSignInAt: '2026-12-01T10:00:00.000Z',
      emailDeliveryStatus: 'suppressed',
      roles: ['support'],
    });
    expect(language).toBe('fr');
  });

  it('[FR-191] status: disabled in Cognito or PROFILE, deleting wins', async () => {
    world.targetEnabled = false;
    expect((await loadUser(TARGET)).metadata.status).toBe('disabled');
    world.items.PROFILE = { status: 'deleting' };
    expect((await loadUser(TARGET)).metadata.status).toBe('deleting');
  });

  it('[FR-191] an unconfirmed account without PROFILE is unconfirmed', async () => {
    world.targetStatus = 'UNCONFIRMED';
    world.items.PROFILE = undefined;
    const snap = await loadUser(TARGET);
    expect(snap.metadata.verification).toBe('unconfirmed');
    expect(snap.hasProfile).toBe(false);
  });

  it('[FR-191] an unknown account is a 404', async () => {
    await expect(loadUser('nobody@example.org')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[NFR-010] reads only PROFILE, COUNTERS, ACTIVITY, QUOTA#<month> and CONFIG#ai (no index, no other key)', async () => {
    await loadUser(TARGET);
    const keys = ddb
      .commandCalls(GetCommand)
      .map((c) => c.args[0].input.Key as { PK: string; SK: string });
    expect(keys.map((k) => `${k.PK}|${k.SK}`).sort()).toEqual(
      [
        `USER#${TARGET}|PROFILE`,
        `USER#${TARGET}|COUNTERS`,
        `USER#${TARGET}|ACTIVITY`,
        `USER#${TARGET}|QUOTA#${thisMonth()}`,
        'CONFIG#ai|CURRENT',
      ].sort(),
    );
    expect(ddb.calls().every((c) => c.args[0].constructor.name === 'GetCommand')).toBe(true);
  });

  it('[FR-148] [CL-28] the limit comes from the runtime configuration, read strongly consistent and never cached', async () => {
    world.items.CURRENT = { monthlyImportQuota: 30 };
    expect((await loadUser(TARGET)).metadata.quota.limit).toBe(30);
    world.items.CURRENT = { monthlyImportQuota: 40 };
    expect((await loadUser(TARGET)).metadata.quota.limit).toBe(40);
    const config = ddb
      .commandCalls(GetCommand)
      .filter((c) => (c.args[0].input.Key as { PK: string }).PK === 'CONFIG#ai');
    expect(config).toHaveLength(2);
    expect(config.every((c) => c.args[0].input.ConsistentRead === true)).toBe(true);
  });

  it('[FR-148] [CL-28] a Europe/Paris user on 2026-11-30T23:30Z reads QUOTA#2026-12 (not the UTC month)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-30T23:30:00.000Z'));
    world.items.PROFILE = { ...world.items.PROFILE, timeZone: 'Europe/Paris' };
    world.items.QUOTA = { importsCounted: 7 };
    const { metadata, timeZone } = await loadUser(TARGET);
    expect(metadata.quota).toMatchObject({ month: '2026-12', used: 7 });
    expect(timeZone).toBe('Europe/Paris');
    const quotaKeys = ddb
      .commandCalls(GetCommand)
      .map((c) => c.args[0].input.Key as { PK: string; SK: string })
      .filter((k) => k.SK.startsWith('QUOTA#'));
    expect(quotaKeys).toEqual([{ PK: `USER#${TARGET}`, SK: 'QUOTA#2026-12' }]);
  });

  it('[FR-148] [CL-28] a Pacific/Auckland user is already in the next month, an invalid zone falls back to Europe/Paris', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-31T20:00:00.000Z'));
    world.items.PROFILE = { ...world.items.PROFILE, timeZone: 'Pacific/Auckland' };
    expect((await loadUser(TARGET)).metadata.quota.month).toBe('2027-01');
    world.items.PROFILE = { ...world.items.PROFILE, timeZone: 'Not/AZone' };
    expect((await loadUser(TARGET)).metadata.quota.month).toBe('2026-12');
  });
});
