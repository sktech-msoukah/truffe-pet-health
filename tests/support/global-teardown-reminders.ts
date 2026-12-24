import { cleanupUser, resolveRuntime } from '../acceptance/identity/helpers.ts';
import {
  readIsolatedState,
  readState,
  removeIsolatedState,
  removeState,
} from '../acceptance/reminders/helpers.ts';
import { isAcceptanceEnabled, loadIdentityAcceptanceEnv } from './env.ts';

/** Global setup of the 004 acceptance run [T036]: its teardown deletes the shared main user and the isolated sweep users of the run. */
export default function setup(): () => Promise<void> {
  return async () => {
    if (!isAcceptanceEnabled()) return;
    const state = readState();
    const isolated = Object.values(readIsolatedState());
    if (state === undefined && isolated.length === 0) return;
    try {
      const rt = await resolveRuntime(loadIdentityAcceptanceEnv());
      for (const u of [...(state === undefined ? [] : [state]), ...isolated]) {
        await cleanupUser(rt, { email: u.email, password: u.password, sub: u.sub }).catch(
          (e: unknown) => console.error(`[T036] user cleanup failed: ${(e as Error).message}`),
        );
      }
    } catch (e) {
      console.error(`[T036] user cleanup failed: ${(e as Error).message}`);
    } finally {
      removeState();
      removeIsolatedState();
    }
  };
}
