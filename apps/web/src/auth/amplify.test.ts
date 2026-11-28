import { type RuntimeConfig } from '@truffe-pet-health/shared/config/runtime-config';
import { Amplify } from 'aws-amplify';
import { describe, expect, it, vi } from 'vitest';
import { buildAmplifyConfig, configureAmplify } from './amplify.ts';

const CONFIG: RuntimeConfig = {
  env: 'dev',
  region: 'eu-west-1',
  apiBaseUrl: 'https://abc123.execute-api.eu-west-1.amazonaws.com',
  webUrl: 'https://d111111abcdef8.cloudfront.net',
  cognito: {
    userPoolId: 'eu-west-1_AbCdEf123',
    userPoolClientId: '1example23456789abcdefghij',
  },
  appVersion: 'local',
};

describe('Amplify configuration', () => {
  it('[PLT-03] [PFR-020] [NFR-013] configures Amplify Auth with exactly the user pool id and client id', () => {
    const configure = vi.spyOn(Amplify, 'configure').mockImplementation(() => undefined);

    configureAmplify(CONFIG);

    expect(configure).toHaveBeenCalledTimes(1);
    expect(configure.mock.calls[0]?.[0]).toStrictEqual({
      Auth: {
        Cognito: {
          userPoolId: 'eu-west-1_AbCdEf123',
          userPoolClientId: '1example23456789abcdefghij',
        },
      },
    });
  });

  it('[PLT-03] [NFR-013] passes no secret and no other resource category to Amplify', () => {
    const built = buildAmplifyConfig(CONFIG);

    expect(Object.keys(built)).toEqual(['Auth']);
    expect(Object.keys(built.Auth?.Cognito ?? {}).sort()).toEqual([
      'userPoolClientId',
      'userPoolId',
    ]);
    expect(JSON.stringify(built)).not.toMatch(/secret/i);
  });

  it('[PLT-03] [PFR-020] rejects a user pool outside the configured region', () => {
    const foreign = {
      ...CONFIG,
      cognito: { ...CONFIG.cognito, userPoolId: 'us-east-1_AbCdEf123' },
    };

    expect(() => buildAmplifyConfig(foreign)).toThrow(/not in region eu-west-1/);
  });

  it('[PLT-03] [PFR-020] leaves Amplify Auth configured with the runtime ids', () => {
    configureAmplify(CONFIG);

    expect(Amplify.getConfig().Auth?.Cognito).toMatchObject(CONFIG.cognito);
  });
});
