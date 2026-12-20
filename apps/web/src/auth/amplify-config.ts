// Amplify Auth v6 configuration from the runtime config [PLT-03] [PFR-020] [NFR-013].
// Pure and import-free of the Amplify runtime, so it can live in the entry chunk (LCP budget,
// NFR-002): the Amplify libraries are loaded on demand by `ensureAmplify()` (session-core.ts).
// Public identifiers only: user pool id and app client id (public client, no secret).
// Amplify v6 has no `region` key for Auth: the region is derived from the user pool id,
// so the runtime config region is checked against it instead.
import { type RuntimeConfig } from '@truffe-pet-health/shared/config/runtime-config';
import type { ResourcesConfig } from 'aws-amplify';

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
