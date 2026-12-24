// Tests of ses-events.ts [US-039] [FR-105] [NFR-029] (CL-22).
import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

vi.mock('../platform/secrets.ts', () => ({
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
  emailHmac: (e: string) => Promise.resolve(`hmac-${e}`),
}));
const warn = vi.fn();
const info = vi.fn();
const error = vi.fn();
vi.mock('../platform/logger.ts', () => ({ logger: { warn, info, error } }));

const { handler, processSesEvent } = await import('./ses-events.ts');

const ddb = mockClient(DynamoDBDocumentClient);
const CONFIG_SET = 'truffe-pet-health-dev-default';
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';

const mail = (set: string = CONFIG_SET) => ({ tags: { 'ses:configuration-set': [set] } });
const bounce = (bounceType: string, addresses: string[], set?: string) => ({
  'detail-type': 'Email Bounced',
  detail: {
    eventType: 'Bounce',
    mail: mail(set),
    bounce: { bounceType, bouncedRecipients: addresses.map((emailAddress) => ({ emailAddress })) },
  },
});
const complaint = (addresses: string[]) => ({
  'detail-type': 'Email Complaint Received',
  detail: {
    eventType: 'Complaint',
    mail: mail(),
    complaint: { complainedRecipients: addresses.map((emailAddress) => ({ emailAddress })) },
  },
});

const knownUser = (): void => {
  ddb.on(QueryCommand).resolves({
    Items: [{ PK: `USER#${SUB}`, SK: 'PROFILE', GSI2PK: 'EMAIL#x', GSI2SK: 'x' }],
  });
};

beforeEach(() => {
  ddb.reset();
  vi.stubEnv('MAIN_TABLE_NAME', 'main');
  vi.stubEnv('SES_CONFIGURATION_SET', CONFIG_SET);
  warn.mockClear();
  info.mockClear();
  error.mockClear();
  ddb.on(UpdateCommand).resolves({});
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  vi.unstubAllEnvs();
});

describe('ses-events', () => {
  it('[FR-105] [US-039] a permanent bounce suppresses the user found through GSI2 EMAIL#', async () => {
    knownUser();
    const out = await processSesEvent(
      bounce('Permanent', ['Jane@Example.org']),
      new Date('2026-12-24T08:00:00Z'),
    );
    expect(out).toEqual({ suppressed: 1, ignored: 0 });
    const query = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(query.IndexName).toBe('GSI2');
    expect(query.ExpressionAttributeValues).toEqual({ ':g': 'EMAIL#hmac-jane@example.org' });
    const update = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(update.Key).toEqual({ PK: `USER#${SUB}`, SK: 'PROFILE' });
    expect(update.ExpressionAttributeValues).toMatchObject({
      ':s': 'suppressed',
      ':r': 'bounce',
      ':at': '2026-12-24T08:00:00.000Z',
    });
    expect(update.ConditionExpression).toContain('attribute_exists(PK)');
  });

  it('[FR-105] the Lambda handler works when the runtime passes its context as 2nd argument', async () => {
    knownUser();
    const fakeLambdaContext = { awsRequestId: 'req-1', functionName: 'ses-events' };
    const lambda = handler as unknown as (
      event: unknown,
      context: unknown,
    ) => ReturnType<typeof handler>;
    const out = await lambda(bounce('Permanent', ['jane@example.org']), fakeLambdaContext);
    expect(out).toEqual({ suppressed: 1, ignored: 0 });
    const at: unknown =
      ddb.commandCalls(UpdateCommand)[0]!.args[0].input.ExpressionAttributeValues?.[':at'];
    expect(typeof at).toBe('string');
    expect(Number.isNaN(Date.parse(at as string))).toBe(false);
  });

  it('[FR-105] a complaint suppresses with reason complaint', async () => {
    knownUser();
    const out = await handler(complaint(['jane@example.org']));
    expect(out).toEqual({ suppressed: 1, ignored: 0 });
    expect(
      ddb.commandCalls(UpdateCommand)[0]!.args[0].input.ExpressionAttributeValues,
    ).toMatchObject({
      ':r': 'complaint',
    });
  });

  it('[FR-105] a transient bounce changes nothing', async () => {
    const out = await handler(bounce('Transient', ['jane@example.org']));
    expect(out).toEqual({ ignored: 1, reason: 'transient_bounce' });
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-105] an Undetermined bounce is ignored', async () => {
    const out = await handler(bounce('Undetermined', ['jane@example.org']));
    expect(out.ignored).toBe(1);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[US-039] an unknown address gives { ignored: 1 } (deploy smoke)', async () => {
    ddb.on(QueryCommand).resolves({ Items: [] });
    const out = await handler(bounce('Permanent', ['smoke-unknown@example.invalid']));
    expect(out).toEqual({ ignored: 1 });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-105] a foreign configuration set is ignored', async () => {
    const out = await handler(
      bounce('Permanent', ['jane@example.org'], 'truffe-pet-health-prod-default'),
    );
    expect(out.reason).toBe('foreign_configuration_set');
    expect(ddb.calls()).toHaveLength(0);
  });

  it('[FR-105] without the env configuration set every event is ignored', async () => {
    vi.stubEnv('SES_CONFIGURATION_SET', '');
    const out = await handler(bounce('Permanent', ['jane@example.org']));
    expect(out.reason).toBe('foreign_configuration_set');
    expect(ddb.calls()).toHaveLength(0);
  });

  it('[FR-105] malformed or foreign events are ignored', async () => {
    for (const event of [null, 'x', {}, { 'detail-type': 'Email Delivered', detail: {} }]) {
      const out = await handler(event);
      expect(out.ignored).toBe(1);
    }
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-105] a stale index entry (condition failed) is ignored', async () => {
    knownUser();
    const err = Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' });
    ddb.on(UpdateCommand).rejects(err);
    expect(await handler(bounce('Permanent', ['jane@example.org']))).toEqual({ ignored: 1 });
  });

  it('[FR-105] duplicate recipients are processed once and several recipients each', async () => {
    knownUser();
    const out = await handler(
      bounce('Permanent', ['a@example.org', 'A@example.org', 'b@example.org']),
    );
    expect(out).toEqual({ suppressed: 2, ignored: 0 });
  });

  it('[FR-105] a DynamoDB failure throws so that EventBridge retries', async () => {
    ddb.on(QueryCommand).rejects(new Error('boom'));
    await expect(handler(bounce('Permanent', ['jane@example.org']))).rejects.toThrow();
  });

  it('[NFR-029] the address is never logged', async () => {
    knownUser();
    await handler(bounce('Permanent', ['secret.person@example.org']));
    ddb.on(QueryCommand).rejects(new Error('boom'));
    await handler(bounce('Permanent', ['secret.person@example.org'])).catch(() => undefined);
    await handler(bounce('Transient', ['secret.person@example.org']));
    const logged = JSON.stringify([warn.mock.calls, info.mock.calls, error.mock.calls]);
    expect(logged).not.toContain('secret.person');
    expect(logged).not.toContain('example.org');
  });
});

describe('ses-events recipients', () => {
  it('[FR-105] an event without recipients does nothing', async () => {
    expect(await handler(bounce('Permanent', []))).toEqual({ ignored: 0 });
    expect(ddb.calls()).toHaveLength(0);
  });
});
