// Boot-time session helpers [US-003] [US-005] [FR-010] [FR-011] [CL-17]: kept free of the sign-in /
// SRP flow wrappers so the entry chunk stays small (flows live in session.ts, lazy `auth` chunk).
import { fetchAuthSession, signOut as amplifySignOut } from 'aws-amplify/auth';
import { AuthFlowError, mapAuthError } from './errors.ts';

export async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new AuthFlowError(mapAuthError(error));
  }
}

/** Signs out this device: local tokens removed, refresh token revoked (CL-17). */
export function signOutThisDevice(): Promise<void> {
  return guarded(() => amplifySignOut());
}

/** Removes the local Amplify tokens; errors are swallowed (expired or revoked sessions). */
export async function clearLocalSession(): Promise<void> {
  try {
    await amplifySignOut();
  } catch {
    // nothing left to clean
  }
}

/** True when Amplify holds a usable session (refreshes tokens when needed, FR-011). */
export async function hasSession(): Promise<boolean> {
  try {
    const session = await fetchAuthSession();
    return session.tokens?.accessToken !== undefined;
  } catch {
    return false;
  }
}

/** Current access token (refreshed by Amplify), or null when signed out. */
export async function getAccessToken(forceRefresh = false): Promise<string | null> {
  try {
    const session = await fetchAuthSession({ forceRefresh });
    return session.tokens?.accessToken?.toString() ?? null;
  } catch {
    return null;
  }
}
