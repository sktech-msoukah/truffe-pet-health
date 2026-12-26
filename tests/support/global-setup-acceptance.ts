import { isAcceptanceEnabled, loadAcceptanceEnv } from './env.ts';

/**
 * Opt-in guard: without RUN_ACCEPTANCE=1 the suites skip themselves (describe.skipIf) and nothing is required;
 * with it, the smoke variables must be set (loadAcceptanceEnv throws listing every missing one).
 */
export default function setup(): void {
  if (!isAcceptanceEnabled()) return;
  loadAcceptanceEnv();
}
