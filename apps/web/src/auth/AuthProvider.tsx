// Auth state machine [US-003] [FR-011] [FR-033]: unknown → signedOut | signedIn.
// Hub `tokenRefresh_failure` (refresh token expired or revoked) → signedOut + "session expired".
// After sign-in, `GET /v1/me/session` gives the account language, which overrides the UI one.
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  setAcceptancePendingHandler,
  setConsentsRequiredHandler,
  setUnauthorizedHandler,
} from '../api/client.ts';
import { type SessionResponse } from '@truffe-pet-health/shared/api/me';
import { queryKeys, useSession } from '../api/queries.ts';
import { applyAccountLanguage } from '../i18n/index.ts';
import { clearLocalSession, ensureAmplify, hasSession, signOutThisDevice } from './session-core.ts';

export type AuthStatus = 'unknown' | 'signedIn' | 'signedOut';

export interface AuthContextValue {
  status: AuthStatus;
  /** True when the last transition to signedOut was an expired or revoked session. */
  sessionExpired: boolean;
  /** True after an API call answered 409 TERMS_ACCEPTANCE_REQUIRED / consents_missing (CL-19). */
  consentsRequired: boolean;
  /** True after an API call answered 409 TERMS_ACCEPTANCE_REQUIRED / acceptance_pending (CL-02). */
  acceptanceRequired: boolean;
  /** Called once the pending documents were accepted. */
  clearAcceptanceRequired: () => void;
  /** Account session (staffRoles, pendingAcceptances, exportReady, mfaResetPending). */
  account: SessionResponse | undefined;
  /** Called once the consents were recorded. */
  clearConsentsRequired: () => void;
  /** Re-reads the Amplify session (call after a successful sign-in step). */
  refresh: () => Promise<void>;
  /** Signs out this device (CL-17). */
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// Marker kept in the current history entry (a boolean, never a token; not web storage, so nothing to
// list in the storage inventory): `expire()` may run in a page that is reloaded before the redirect
// happens, after the stale tokens were already cleared. A reload keeps `history.state`, so the next page
// load still knows the session expired instead of looking like a visitor who never signed in [US-003] [FR-011].
const EXPIRED_MARKER = 'truffeSessionExpired';

function currentHistoryState(): Record<string, unknown> {
  const state: unknown = window.history.state;
  return typeof state === 'object' && state !== null ? (state as Record<string, unknown>) : {};
}

function readExpiredMarker(): boolean {
  try {
    return currentHistoryState()[EXPIRED_MARKER] === true;
  } catch {
    return false;
  }
}

function writeExpiredMarker(expired: boolean): void {
  try {
    const state = currentHistoryState();
    if (expired === (state[EXPIRED_MARKER] === true)) return;
    const next: Record<string, unknown> = { ...state };
    if (expired) next[EXPIRED_MARKER] = true;
    else delete next[EXPIRED_MARKER];
    // Keeps the router's own fields (key, idx, usr) and the current URL.
    window.history.replaceState(next, '');
  } catch {
    // history unavailable: the in-memory flag still works for this page load
  }
}

export function AuthProvider({ children }: { children: ReactNode }): ReactElement {
  const [status, setStatus] = useState<AuthStatus>('unknown');
  const [sessionExpired, setSessionExpired] = useState(readExpiredMarker);
  const [consentsRequired, setConsentsRequired] = useState(false);
  const [acceptanceRequired, setAcceptanceRequired] = useState(false);
  // Mirrors `status` for the Hub listener, and tells an explicit sign-out from a lost session.
  const statusRef = useRef<AuthStatus>('unknown');
  const userSignOutRef = useRef(false);
  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  const queryClient = useQueryClient();
  const { i18n } = useTranslation();

  const expire = useCallback(() => {
    // Synchronous: the signOut below emits a Hub `signedOut` that must not re-enter expire().
    statusRef.current = 'signedOut';
    writeExpiredMarker(true);
    // Drop the stale Amplify tokens too, so a reload does not look signed in again [m5].
    void clearLocalSession();
    setSessionExpired(true);
    setConsentsRequired(false);
    setAcceptanceRequired(false);
    setStatus('signedOut');
    queryClient.removeQueries({ queryKey: queryKeys.session });
  }, [queryClient]);

  const clearConsentsRequired = useCallback(() => setConsentsRequired(false), []);
  const clearAcceptanceRequired = useCallback(() => {
    setAcceptanceRequired(false);
    void queryClient.invalidateQueries({ queryKey: queryKeys.session });
  }, [queryClient]);

  const refresh = useCallback(async () => {
    const signedIn = await hasSession();
    if (signedIn) {
      userSignOutRef.current = false;
      writeExpiredMarker(false);
      setSessionExpired(false);
    }
    setStatus(signedIn ? 'signedIn' : 'signedOut');
  }, []);

  useEffect(() => {
    let active = true;
    let stop: () => void = () => undefined;
    // Hub lives in the lazily loaded Amplify core (entry chunk budget, NFR-002). The listener is
    // registered BEFORE the boot session check: a revoked or expired refresh token makes that check
    // fail and emit `tokenRefresh_failure`; it must be heard so the redirect carries ?expired=1
    // instead of plain /sign-in [US-003] [FR-011].
    void ensureAmplify()
      .then(() => import('aws-amplify/utils'))
      .then(({ Hub }) => {
        if (!active) return;
        stop = Hub.listen('auth', ({ payload }) => {
          switch (payload.event) {
            case 'signedIn':
              userSignOutRef.current = false;
              writeExpiredMarker(false);
              setSessionExpired(false);
              setStatus('signedIn');
              break;
            case 'signedOut':
              // Amplify clears the tokens of a revoked/expired session and may emit `signedOut`
              // before `tokenRefresh_failure`. Tokens only disappear if a session existed, so a
              // sign-out the user did not ask for is an expired session, whichever event comes
              // first [US-003] [FR-011].
              if (!userSignOutRef.current && statusRef.current !== 'signedOut') {
                expire();
                break;
              }
              setConsentsRequired(false);
              setAcceptanceRequired(false);
              setStatus('signedOut');
              queryClient.removeQueries({ queryKey: queryKeys.session });
              break;
            case 'tokenRefresh_failure':
              expire();
              break;
            default:
              break;
          }
        });
      })
      .catch(() => undefined)
      .then(() => hasSession())
      .then((signedIn) => {
        if (signedIn) {
          writeExpiredMarker(false);
          if (active) setSessionExpired(false);
        }
        if (active)
          setStatus((current) =>
            current === 'unknown' ? (signedIn ? 'signedIn' : 'signedOut') : current,
          );
      });
    setUnauthorizedHandler(expire);
    setConsentsRequiredHandler(() => setConsentsRequired(true));
    setAcceptancePendingHandler(() => {
      setAcceptanceRequired(true);
      void queryClient.invalidateQueries({ queryKey: queryKeys.session });
    });
    return () => {
      setAcceptancePendingHandler(null);
      setConsentsRequiredHandler(null);
      active = false;
      stop();
      setUnauthorizedHandler(null);
    };
  }, [expire, queryClient]);

  const account = useSession(status === 'signedIn');
  const accountLanguage = account.data?.language;
  useEffect(() => {
    if (accountLanguage) void applyAccountLanguage(accountLanguage, i18n);
  }, [accountLanguage, i18n]);

  const signOut = useCallback(async () => {
    userSignOutRef.current = true;
    writeExpiredMarker(false);
    try {
      await signOutThisDevice();
    } finally {
      setSessionExpired(false);
      setConsentsRequired(false);
      setAcceptanceRequired(false);
      setStatus('signedOut');
      queryClient.clear();
    }
  }, [queryClient]);

  const account_ = account.data;
  const value = useMemo(
    () => ({
      status,
      sessionExpired,
      consentsRequired,
      clearConsentsRequired,
      acceptanceRequired: acceptanceRequired || (account_?.pendingAcceptances?.length ?? 0) > 0,
      clearAcceptanceRequired,
      account: account_,
      refresh,
      signOut,
    }),
    [
      status,
      sessionExpired,
      consentsRequired,
      clearConsentsRequired,
      acceptanceRequired,
      clearAcceptanceRequired,
      account_,
      refresh,
      signOut,
    ],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}
