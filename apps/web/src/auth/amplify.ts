// Amplify Auth v6 configuration from the runtime config [PLT-03] [PFR-020] [NFR-013].
// Public identifiers only: user pool id and app client id (public client, no secret).
// Amplify v6 has no `region` key for Auth: the region is derived from the user pool id,
// so the runtime config region is checked against it instead.
import { type RuntimeConfig } from '@truffe-pet-health/shared/config/runtime-config';
import { Amplify, type ResourcesConfig } from 'aws-amplify';
import { setApiBaseUrl } from '../api/client.ts';

/** Builds the Amplify resources config. Throws when the pool id is not in `config.region`. */
export function buildAmplifyConfig(config: RuntimeConfig): ResourcesConfig {
  const { userPoolId, userPoolClientId } = config.cognito;
  if (!userPoolId.startsWith(`${config.region}_`)) {
    throw new Error(`User pool ${userPoolId} is not in region ${config.region}`);
  }
  return {
    Auth: {
      Cognito: { userPoolId, userPoolClientId },
    },
  };
}

/** Configures Amplify (Auth only) from the validated runtime config. */
export function configureAmplify(config: RuntimeConfig): void {
  Amplify.configure(buildAmplifyConfig(config));
  setApiBaseUrl(config.apiBaseUrl);
}
