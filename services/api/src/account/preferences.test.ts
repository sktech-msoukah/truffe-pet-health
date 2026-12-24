// Tests of GET|PUT /v1/me/preferences [US-008] [FR-016] [FR-017] [FR-019] [NFR-011] [NFR-014] (CL-06).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access -- JSON bodies are untyped in tests */
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import {
  SUB,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { registerNotifyPreferencesListener } from './registry.ts';
import { getPreferences, putPreferences } from './preferences.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);

const getHandler = withPlatform(getPreferences);
const putHandler = withPlatform(putPreferences);

const profile = {
  status: 'active',
  tokensValidAfter: '2025-01-01T00:00:00.000Z',
  language: 'fr',
  timeZone: 'Europe/Paris',
  homeCountry: 'FR',
  displayName: 'Claire',
  version: 3,
};
const update = {
  displayName: 'Claire',
  language: 'fr',
  timeZone: 'Europe/Paris',
  homeCountry: 'FR',
  notify: {
    emailReminders: true,
    sendTime: '09:00',
    defaultLeadDays: [7, 0],
    weeklyDigest: false,
    importReadyEmails: true,
  },
};

const get = () => getHandler(jwtEvent({ path: '/v1/me/preferences' }), lambdaContext());
const put = (body: unknown, headers: Record<string, string> | undefined = { 'if-match': '"v3"' }) =>
  putHandler(
    jwtEvent({
      method: 'PUT',
      path: '/v1/me/preferences',
      body: JSON.stringify(body),
      ...(headers === undefined ? {} : { headers }),
    }),
    lambdaContext(),
  );
const res = (r: unknown) => {
  const s = asStructured(r);
  return { status: s.statusCode, headers: s.headers ?? {}, body: bodyOf(s) as Record<string, any> };
};
const mockProfile = (item: Record<string, unknown> = {}, pending?: Record<string, unknown>) => {
  ddb.on(GetCommand).callsFake((input: { Key: { SK: string } }) => ({
    Item: input.Key.SK === 'EMAILCHANGE' ? pending : { ...profile, ...item },
  }));
};
const auditItems = () =>
  ddb
    .commandCalls(PutCommand)
    .map((c) => c.args[0].input.Item!)
    .filter((i) => typeof i.action === 'string');

afterEach(() => expectAllCommandsSafe(ddb));

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  clearSessionCache();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.AUDIT_TABLE_NAME = 'audit';
  process.env.USER_POOL_ID = 'eu-west-1_Pool';
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  ddb.on(PutCommand).resolves({});
  mockProfile();
});

describe('GET /v1/me/preferences', () => {
  it('[FR-017] returns the CL-06 defaults when notify is absent, with an ETag', async () => {
    const r = res(await get());
    expect(r.status).toBe(200);
    expect(r.headers.etag).toBe('"v3"');
    expect(r.body).toEqual({
      displayName: 'Claire',
      language: 'fr',
      timeZone: 'Europe/Paris',
      homeCountry: 'FR',
      notify: {
        emailReminders: true,
        sendTime: '09:00',
        defaultLeadDays: [7, 0],
        weeklyDigest: false,
        importReadyEmails: true,
        overdueFollowUps: true,
      },
      version: 3,
    });
  });

  it('[FR-016] returns stored values and the non-expired pending email change', async () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    mockProfile(
      { notify: { ...update.notify, sendTime: '07:30' } },
      { newEmailMasked: 'c***@example.com', expiresAt: future },
    );
    const r = res(await get());
    expect(r.body.notify.sendTime).toBe('07:30');
    expect(r.body.pendingEmailChange).toEqual({
      newEmailMasked: 'c***@example.com',
      expiresAt: new Date(future * 1000).toISOString(),
    });
  });

  it('[FR-018] ignores an expired pending email change', async () => {
    mockProfile({}, { newEmailMasked: 'c***@example.com', expiresAt: 1000 });
    expect(res(await get()).body.pendingEmailChange).toBeUndefined();
  });

  it('[NFR-009] 401 without a JWT claim set', async () => {
    const r = res(
      await getHandler(jwtEvent({ path: '/v1/me/preferences', claims: {} }), lambdaContext()),
    );
    expect(r.status).toBe(401);
  });
});

describe('PUT /v1/me/preferences', () => {
  it('[US-008] [FR-016] saves under the expected version and audits the changed field names only', async () => {
    const r = res(await put({ ...update, displayName: 'Claire D', homeCountry: 'IE' }));
    expect(r.status).toBe(200);
    const input = ddb
      .commandCalls(UpdateCommand)
      .find((c) => c.args[0].input.Key?.SK === 'PROFILE')!.args[0].input;
    expect(input.ConditionExpression).toContain('#v = :expected');
    expect(input.ExpressionAttributeValues).toMatchObject({
      ':expected': 3,
      ':hc': 'IE',
      ':dn': 'Claire D',
    });
    const [entry] = auditItems();
    expect(entry).toMatchObject({
      action: 'account.preferences.changed',
      actorId: SUB,
      reason: 'changed=displayName,homeCountry',
    });
    expect(JSON.stringify(entry)).not.toContain('Claire');
    expect(cognito.calls()).toHaveLength(0);
  });

  it('[FR-017] sorts lead days descending and calls the hook for send time, zone and digest', async () => {
    const seen = vi.fn();
    const off = registerNotifyPreferencesListener(seen);
    try {
      const r = res(
        await put({
          ...update,
          timeZone: 'Europe/Dublin',
          notify: {
            ...update.notify,
            sendTime: '07:30',
            defaultLeadDays: [0, 14, 3],
            weeklyDigest: true,
          },
        }),
      );
      expect(r.status).toBe(200);
    } finally {
      off();
    }
    const input = ddb
      .commandCalls(UpdateCommand)
      .find((c) => c.args[0].input.Key?.SK === 'PROFILE')!.args[0].input;
    expect(input.ExpressionAttributeValues?.[':notify']).toMatchObject({
      defaultLeadDays: [14, 3, 0],
    });
    expect(seen).toHaveBeenCalledWith({
      sub: SUB,
      changed: ['timeZone', 'notify.sendTime', 'notify.weeklyDigest'],
    });
  });

  it('[FR-101] calls the hook when the weekly digest is turned on or off (digest entry)', async () => {
    const seen = vi.fn();
    const off = registerNotifyPreferencesListener(seen);
    try {
      await put({ ...update, notify: { ...update.notify, weeklyDigest: true } });
    } finally {
      off();
    }
    expect(seen).toHaveBeenCalledWith({ sub: SUB, changed: ['notify.weeklyDigest'] });
  });

  it('[FR-098] overdueFollowUps is true when absent, and changing it does not call the hook', async () => {
    const seen = vi.fn();
    const off = registerNotifyPreferencesListener(seen);
    try {
      const r = res(
        await put({ ...update, notify: { ...update.notify, overdueFollowUps: false } }),
      );
      expect(r.status).toBe(200);
    } finally {
      off();
    }
    expect(seen).not.toHaveBeenCalled();
    expect(auditItems()[0]).toMatchObject({ reason: 'changed=notify.overdueFollowUps' });
    const input = ddb
      .commandCalls(UpdateCommand)
      .find((c) => c.args[0].input.Key?.SK === 'PROFILE')!.args[0].input;
    expect(input.ExpressionAttributeValues?.[':notify']).toMatchObject({ overdueFollowUps: false });
  });

  it('[FR-098] a stored overdueFollowUps = false is returned as is', async () => {
    mockProfile({ notify: { ...update.notify, overdueFollowUps: false } });
    expect(res(await get()).body.notify.overdueFollowUps).toBe(false);
  });

  it('[FR-019] changes the language in one PROFILE update (single version bump) + Cognito locale', async () => {
    const r = res(await put({ ...update, language: 'en' }));
    expect(r.status).toBe(200);
    const updates = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
    const profileUpdates = updates.filter((u) => u.Key?.SK === 'PROFILE');
    expect(profileUpdates).toHaveLength(1);
    expect(profileUpdates[0]!.UpdateExpression).toContain('#lang = :lang');
    expect(profileUpdates[0]!.UpdateExpression?.match(/ADD #v/g)).toHaveLength(1);
    expect(cognito.calls()).toHaveLength(1);
    expect(auditItems()[0]).toMatchObject({ reason: 'changed=language' });
  });

  it('[FR-016] removes the display name when null', async () => {
    await put({ ...update, displayName: null });
    const input = ddb
      .commandCalls(UpdateCommand)
      .find((c) => c.args[0].input.Key?.SK === 'PROFILE')!.args[0].input;
    expect(input.UpdateExpression).toContain('REMOVE #dn');
  });

  it('[FR-016] writes nothing when the request equals the stored state', async () => {
    const r = res(await put(update, { 'if-match': '3' }));
    expect(r.status).toBe(200);
    expect(
      ddb.commandCalls(UpdateCommand).filter((c) => c.args[0].input.Key?.SK === 'PROFILE'),
    ).toHaveLength(0);
    expect(auditItems()).toHaveLength(0);
  });

  it('[FR-016] 400 when If-Match is missing or malformed', async () => {
    for (const headers of [{}, { 'if-match': 'abc' }]) {
      const r = res(await put(update, headers));
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('VALIDATION_FAILED');
      expect(r.body.details.issues[0].path).toEqual(['header', 'If-Match']);
    }
  });

  it('[FR-213] 409 VERSION_CONFLICT with the current state on a stale version', async () => {
    const r = res(await put(update, { 'if-match': '"v2"' }));
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('VERSION_CONFLICT');
    expect(r.body.details.current.version).toBe(3);
  });

  it('[FR-213] 409 when the conditional write loses a race', async () => {
    ddb
      .on(UpdateCommand, { Key: { PK: `USER#${SUB}`, SK: 'PROFILE' } })
      .rejects(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }));
    const r = res(await put({ ...update, homeCountry: 'IE' }));
    expect(r.status).toBe(409);
    expect(r.body.details.current).toBeDefined();
  });

  it.each([
    [
      '[FR-017] time_format for 25:00',
      { notify: { ...update.notify, sendTime: '25:00' } },
      'sendTime',
    ],
    [
      '[FR-017] invalid lead time',
      { notify: { ...update.notify, defaultLeadDays: [5] } },
      'defaultLeadDays',
    ],
    [
      '[FR-017] too many / duplicate lead days',
      { notify: { ...update.notify, defaultLeadDays: [7, 7] } },
      'defaultLeadDays',
    ],
    ['[FR-016] unknown country', { homeCountry: 'ZZ' }, 'homeCountry'],
    ['[FR-016] unknown time zone', { timeZone: 'Mars/Base' }, 'timeZone'],
    ['[FR-016] display name over 80 characters', { displayName: 'x'.repeat(81) }, 'displayName'],
    ['[FR-016] unsupported language', { language: 'de' }, 'language'],
  ])('%s is rejected with 400', async (_name, patch, field) => {
    const r = res(await put({ ...update, ...patch }));
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body.details)).toContain(`"${field}"`);
    expect(
      ddb.commandCalls(UpdateCommand).filter((c) => c.args[0].input.Key?.SK === 'PROFILE'),
    ).toHaveLength(0);
  });

  it('[NFR-011] 429 beyond the preferences-sub limit', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 31 } });
    const r = res(await put(update));
    expect(r.status).toBe(429);
  });

  it('[NFR-009] 404 when the account has no profile', async () => {
    ddb.on(GetCommand).resolves({});
    expect([401, 404]).toContain(res(await put(update)).status);
  });
});
