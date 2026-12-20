// Boot-time session helpers [US-003] [US-005] [FR-010] [FR-011] [CL-17]: kept free of the sign-in /
// SRP flow wrappers so the entry chunk stays small (flows live in session.ts, lazy `auth` chunk).
// The Amplify libraries are imported on demand (never in the entry chunk): LCP budget, NFR-002.
import { type RuntimeConfig } from '@truffe-pet-health/shared/config/runtime-config';
import type {
  confirmResetPassword,
  confirmSignIn,
  confirmSignUp,
  fetchAuthSession,
  getCurrentUser,
  resetPassword,
  signIn,
  signOut,
} from 'aws-amplify/auth';
import { AuthFlowError, mapAuthError } from './errors.ts';

/** The subset of `aws-amplify/auth` used by the app (named type imports only, see eslint). */
export interface AmplifyAuth {
  confirmResetPassword: typeof confirmResetPassword;
  confirmSignIn: typeof confirmSignIn;
  confirmSignUp: typeof confirmSignUp;
  fetchAuthSession: typeof fetchAuthSession;
  getCurrentUser: typeof getCurrentUser;
  resetPassword: typeof resetPassword;
  signIn: typeof signIn;
  signOut: typeof signOut;
}

let pendingConfig: RuntimeConfig | null = null;
let amplifyReady: Promise<void> | null = null;

/** Remembers the runtime config; Amplify is configured on its first use (`ensureAmplify`). */
export function setAmplifyRuntimeConfig(config: RuntimeConfig): void {
  pendingConfig = config;
  amplifyReady = null;
}

/** Loads and configures Amplify once (no-op configuration when no runtime config was set). */
export function ensureAmplify(): Promise<void> {
  amplifyReady ??= pendingConfig
    ? import('./amplify.ts').then((module) => module.configureAmplify(pendingConfig!))
    : Promise.resolve();
  return amplifyReady;
}

/** Amplify Auth module, loaded and configured on demand. */
export async function loadAuth(): Promise<AmplifyAuth> {
  await ensureAmplify();
  return import('aws-amplify/auth');
}

export async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new AuthFlowError(mapAuthError(error));
  }
}

/** Signs out this device: local tokens removed, refresh token revoked (CL-17). */
export function signOutThisDevice(): Promise<void> {
  return guarded(async () => (await loadAuth()).signOut());
}

/** Removes the local Amplify tokens; errors are swallowed (expired or revoked sessions). */
export async function clearLocalSession(): Promise<void> {
  try {
    await (await loadAuth()).signOut();
  } catch {
    // nothing left to clean
  }
}

/** True when Amplify holds a usable session (refreshes tokens when needed, FR-011). */
export async function hasSession(): Promise<boolean> {
  try {
    const session = await (await loadAuth()).fetchAuthSession();
    return session.tokens?.accessToken !== undefined;
  } catch {
    return false;
  }
}

/** Current access token (refreshed by Amplify), or null when signed out. */
export async function getAccessToken(forceRefresh = false): Promise<string | null> {
  try {
    const session = await (await loadAuth()).fetchAuthSession({ forceRefresh });
    return session.tokens?.accessToken?.toString() ?? null;
  } catch {
    return null;
  }
}
