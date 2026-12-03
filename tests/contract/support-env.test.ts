import { describe, expect, it } from 'vitest';

import { loadAcceptanceEnv, loadSmokeEnv, MissingEnvError } from '../support/env.ts';

describe('support/env [PFR-026]', () => {
  it('[PFR-026] loadSmokeEnv lists every missing variable', () => {
    expect(() => loadSmokeEnv({})).toThrow(MissingEnvError);
    expect(() => loadSmokeEnv({})).toThrow(/SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION/);
  });

  it('[PFR-026] loadSmokeEnv returns trimmed values without trailing slash', () => {
    const env = loadSmokeEnv({
      SMOKE_API_URL: ' https://api.example.test/ ',
      SMOKE_WEB_URL: 'https://web.example.test//',
      AWS_REGION: 'eu-west-1',
    });
    expect(env).toEqual({
      apiUrl: 'https://api.example.test',
      webUrl: 'https://web.example.test',
      region: 'eu-west-1',
    });
  });

  it('[PFR-026] loadAcceptanceEnv requires RUN_ACCEPTANCE=1', () => {
    expect(() => loadAcceptanceEnv({})).toThrow(/RUN_ACCEPTANCE/);
  });
});
