// Amplify Auth v6 configuration from the runtime config [PLT-03] [PFR-020] [NFR-013].
// Lazy chunk: only loaded (with the Amplify libraries) by `ensureAmplify()` in session-core.ts.
import { type RuntimeConfig } from '@truffe-pet-health/shared/config/runtime-config';
import { Amplify } from 'aws-amplify';
import { setApiBaseUrl } from '../api/client.ts';
import { buildAmplifyConfig } from './amplify-config.ts';

export { buildAmplifyConfig };

/** Configures Amplify (Auth only) from the validated runtime config. */
export function configureAmplify(config: RuntimeConfig): void {
  Amplify.configure(buildAmplifyConfig(config));
  setApiBaseUrl(config.apiBaseUrl);
}
