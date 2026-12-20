// Tests of the CustomMessage trigger [FR-004] [FR-009] [FR-032] [FR-034] (CL-06, CL-10).
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { Context, CustomMessageTriggerEvent } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../platform/ddb.ts', async () => {
  const { DynamoDBDocumentClient: Doc } = await import('@aws-sdk/lib-dynamodb');
  const { DynamoDBClient: Ddb } = await import('@aws-sdk/client-dynamodb');
  const client = Doc.from(new Ddb({ region: 'eu-west-1' }));
  return { getDocClient: () => client, mainTableName: () => 'main-table' };
});
vi.mock('../../platform/rate-limit-deps.ts', () => ({
  initRateLimitDeps: () => undefined,
  rateLimitSubjectHash: (key: string, raw: string) => Promise.resolve(`h-${key}-${raw}`),
}));

import { handler } from './custom-message.ts';

const ddbMock = mockClient(DynamoDBDocumentClient);

const CODE = '{####}';
const SUB = 'sub-123';

const makeEvent = (
  triggerSource: string,
  attrs: Record<string, string> = { sub: SUB },
): CustomMessageTriggerEvent =>
  ({
    version: '1',
    region: 'eu-west-1',
    userPoolId: 'pool',
    userName: SUB,
    callerContext: { awsSdkVersion: '1', clientId: 'c' },
    triggerSource,
    request: { userAttributes: attrs, codeParameter: CODE, linkParameter: '{##link##}' },
    response: { smsMessage: '', emailMessage: '', emailSubject: '' },
  }) as unknown as CustomMessageTriggerEvent;

const run = (event: CustomMessageTriggerEvent) =>
  handler(event, {} as Context, () => undefined) as Promise<CustomMessageTriggerEvent>;

const count = (s: string, sub: string): number => s.split(sub).length - 1;

beforeEach(() => {
  ddbMock.reset();
  ddbMock.on(GetCommand).resolves({ Item: undefined });
  ddbMock.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
});

describe('custom-message trigger', () => {
  it.each([
    ['CustomMessage_SignUp', 'Votre code de vérification Truffe'],
    ['CustomMessage_ResendCode', 'Votre nouveau code de vérification Truffe'],
    ['CustomMessage_ForgotPassword', 'Réinitialisation de votre mot de passe Truffe'],
    ['CustomMessage_UpdateUserAttribute', 'Confirmez la modification de votre compte Truffe'],
    ['CustomMessage_VerifyUserAttribute', 'Confirmez la modification de votre compte Truffe'],
  ])(
    '[FR-004] [FR-009] %s renders the French template with {####} exactly once',
    async (source, subject) => {
      const out = await run(makeEvent(source, { sub: SUB, locale: 'fr' }));
      expect(out.response.emailSubject).toBe(subject);
      expect(count(out.response.emailMessage ?? '', CODE)).toBe(1);
      expect(out.response.emailMessage).not.toContain('http');
    },
  );

  it('[FR-032] [FR-034] renders English from PROFILE.language when the profile exists (over the locale attribute)', async () => {
    ddbMock.on(GetCommand).resolves({ Item: { language: 'en' } });
    const out = await run(makeEvent('CustomMessage_ForgotPassword', { sub: SUB, locale: 'fr' }));
    expect(out.response.emailSubject).toBe('Reset your Truffe password');
    expect(count(out.response.emailMessage ?? '', CODE)).toBe(1);
  });

  it('[FR-034] falls back to the locale attribute when there is no profile (sign-up)', async () => {
    const out = await run(makeEvent('CustomMessage_SignUp', { sub: SUB, locale: 'en' }));
    expect(out.response.emailSubject).toMatch(/Truffe/);
    expect(out.response.emailSubject).not.toMatch(/Votre/);
    expect(out.response.emailMessage).toContain('lang="en"');
  });

  it('[FR-034] falls back to French without profile nor locale', async () => {
    const out = await run(makeEvent('CustomMessage_SignUp', { sub: SUB }));
    expect(out.response.emailMessage).toContain('lang="fr"');
  });

  it('[FR-034] falls back to the locale when the profile lookup fails', async () => {
    ddbMock.on(GetCommand).rejects(new Error('boom'));
    const out = await run(makeEvent('CustomMessage_SignUp', { sub: SUB, locale: 'en' }));
    expect(out.response.emailMessage).toContain('lang="en"');
  });

  it('[FR-004] other trigger sources return the event unchanged', async () => {
    const event = makeEvent('CustomMessage_AdminCreateUser');
    const out = await run(event);
    expect(out.response).toEqual({ smsMessage: '', emailMessage: '', emailSubject: '' });
    expect(ddbMock.calls()).toHaveLength(0);
  });

  it('[FR-004] CustomMessage_ResendCode consumes the resend-user window and allows the 5th code', async () => {
    ddbMock.on(UpdateCommand).resolves({ Attributes: { count: 5 } });
    const out = await run(makeEvent('CustomMessage_ResendCode'));
    expect(count(out.response.emailMessage ?? '', CODE)).toBe(1);
    const update = ddbMock.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(update?.Key?.PK).toContain('RATE#resend-user#h-sub-sub-123');
  });

  it('[FR-004] CustomMessage_ResendCode throws above 5 per hour', async () => {
    ddbMock.on(UpdateCommand).resolves({ Attributes: { count: 6 } });
    await expect(run(makeEvent('CustomMessage_ResendCode'))).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
  });

  it('[FR-004] the other sources do not consume the resend window', async () => {
    await run(makeEvent('CustomMessage_SignUp'));
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-004] a counter outage does not block the resend email', async () => {
    ddbMock.on(UpdateCommand).rejects(new Error('throttled'));
    const out = await run(makeEvent('CustomMessage_ResendCode'));
    expect(count(out.response.emailMessage ?? '', CODE)).toBe(1);
  });

  it('[FR-032] every language of every code template carries the placeholder once', async () => {
    for (const locale of ['fr', 'en']) {
      for (const source of ['CustomMessage_SignUp', 'CustomMessage_ForgotPassword']) {
        const out = await run(makeEvent(source, { sub: SUB, locale }));
        expect(count(out.response.emailMessage ?? '', CODE)).toBe(1);
        expect(out.response.emailSubject?.length).toBeLessThanOrEqual(140);
      }
    }
  });
});
