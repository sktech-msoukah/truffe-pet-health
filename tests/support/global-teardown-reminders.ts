import { cleanupUser, resolveRuntime } from '../acceptance/identity/helpers.ts';
import { readState, removeState } from '../acceptance/reminders/helpers.ts';
import { isAcceptanceEnabled, loadIdentityAcceptanceEnv } from './env.ts';

/** Global setup of the 004 acceptance run [T036]: its teardown deletes the shared main user of the run. */
export default function setup(): () => Promise<void> {
  return async () => {
    if (!isAcceptanceEnabled()) return;
    const state = readState();
    if (state === undefined) return;
    try {
      const rt = await resolveRuntime(loadIdentityAcceptanceEnv());
      await cleanupUser(rt, { email: state.email, password: state.password, sub: state.sub });
    } catch (e) {
      console.error(`[T036] main user cleanup failed: ${(e as Error).message}`);
    } finally {
      removeState();
    }
  };
}
