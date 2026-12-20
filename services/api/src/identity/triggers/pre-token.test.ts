import { clearCaches } from '@aws-lambda-powertools/parameters';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import type { PreTokenGenerationV2TriggerEvent } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handler } from './pre-token.ts';

const SERVER = 'server-client-id';
const ssm = mockClient(SSMClient);

const event = (clientId: string, triggerSource = 'TokenGeneration_Authentication') =>
  ({
    version: '2',
    triggerSource,
    region: 'eu-west-1',
    userPoolId: 'eu-west-1_TEST',
    userName: 'u',
    callerContext: { awsSdkVersion: 'test', clientId },
    request: { userAttributes: {}, groupConfiguration: { groupsToOverride: ['owners'] } },
    response: { claimsAndScopeOverrideDetails: {} },
  }) as unknown as PreTokenGenerationV2TriggerEvent;

const suppressed = ['aws.cognito.signin.user.admin'];

beforeEach(() => {
  process.env.SERVER_CLIENT_ID_PARAM = '/truffe-pet-health/dev/auth/server-client-id';
  clearCaches();
  ssm.reset();
  ssm.on(GetParameterCommand).resolves({ Parameter: { Name: 'x', Value: SERVER } });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('pre-token-generation V2', () => {
  it('[NFR-009] suppresses the scope when the SSM lookup hangs past 800 ms (n4)', async () => {
    vi.useFakeTimers();
    ssm.reset();
    ssm.on(GetParameterCommand).callsFake(() => new Promise(() => undefined));
    const pending = handler(event(SERVER));
    await vi.advanceTimersByTimeAsync(801);
    const out = await pending;
    expect(
      out.response.claimsAndScopeOverrideDetails.accessTokenGeneration?.scopesToSuppress,
    ).toEqual(suppressed);
  });

  it.each([
    'TokenGeneration_Authentication',
    'TokenGeneration_RefreshTokens',
    'TokenGeneration_HostedAuth',
    'TokenGeneration_NewPasswordChallenge',
    'TokenGeneration_AuthenticateDevice',
  ])('[FR-012] [NFR-009] suppresses the admin scope for the web client on %s', async (source) => {
    const out = await handler(event('web-client', source));
    expect(
      out.response.claimsAndScopeOverrideDetails.accessTokenGeneration?.scopesToSuppress,
    ).toEqual(suppressed);
  });

  it('[FR-013] suppresses for an unknown or mobile client', async () => {
    const out = await handler(event('mobile-client'));
    expect(
      out.response.claimsAndScopeOverrideDetails.accessTokenGeneration?.scopesToSuppress,
    ).toEqual(suppressed);
  });

  it('[FR-015] leaves the server client response unchanged', async () => {
    const out = await handler(event(SERVER));
    expect(out.response).toEqual({ claimsAndScopeOverrideDetails: {} });
  });

  it('[NFR-009] suppresses and does not throw when the SSM lookup fails', async () => {
    ssm.reset();
    ssm.on(GetParameterCommand).rejects(new Error('denied'));
    const out = await handler(event(SERVER));
    expect(
      out.response.claimsAndScopeOverrideDetails.accessTokenGeneration?.scopesToSuppress,
    ).toEqual(suppressed);
  });

  it('does not alter groups and caches the parameter', async () => {
    const first = await handler(event('web-client'));
    await handler(event('web-client', 'TokenGeneration_RefreshTokens'));
    expect(first.response.claimsAndScopeOverrideDetails.groupOverrideDetails).toBeUndefined();
    expect(first.request.groupConfiguration.groupsToOverride).toEqual(['owners']);
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(1);
  });
});
