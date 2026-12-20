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
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { setConsentsRequiredHandler, setUnauthorizedHandler } from '../api/client.ts';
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
  /** Called once the consents were recorded. */
  clearConsentsRequired: () => void;
  /** Re-reads the Amplify session (call after a successful sign-in step). */
  refresh: () => Promise<void>;
  /** Signs out this device (CL-17). */
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }): ReactElement {
  const [status, setStatus] = useState<AuthStatus>('unknown');
  const [sessionExpired, setSessionExpired] = useState(false);
  const [consentsRequired, setConsentsRequired] = useState(false);
  const queryClient = useQueryClient();
  const { i18n } = useTranslation();

  const expire = useCallback(() => {
    // Drop the stale Amplify tokens too, so a reload does not look signed in again [m5].
    void clearLocalSession();
    setSessionExpired(true);
    setConsentsRequired(false);
    setStatus('signedOut');
    queryClient.removeQueries({ queryKey: queryKeys.session });
  }, [queryClient]);

  const clearConsentsRequired = useCallback(() => setConsentsRequired(false), []);

  const refresh = useCallback(async () => {
    const signedIn = await hasSession();
    if (signedIn) setSessionExpired(false);
    setStatus(signedIn ? 'signedIn' : 'signedOut');
  }, []);

  useEffect(() => {
    let active = true;
    void hasSession().then((signedIn) => {
      if (active)
        setStatus((current) =>
          current === 'unknown' ? (signedIn ? 'signedIn' : 'signedOut') : current,
        );
    });
    let stop: () => void = () => undefined;
    // Hub lives in the lazily loaded Amplify core (entry chunk budget, NFR-002).
    void ensureAmplify()
      .then(() => import('aws-amplify/utils'))
      .then(({ Hub }) => {
        if (!active) return;
        stop = Hub.listen('auth', ({ payload }) => {
          switch (payload.event) {
            case 'signedIn':
              setSessionExpired(false);
              setStatus('signedIn');
              break;
            case 'signedOut':
              setConsentsRequired(false);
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
      });
    setUnauthorizedHandler(expire);
    setConsentsRequiredHandler(() => setConsentsRequired(true));
    return () => {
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
    try {
      await signOutThisDevice();
    } finally {
      setSessionExpired(false);
      setConsentsRequired(false);
      setStatus('signedOut');
      queryClient.clear();
    }
  }, [queryClient]);

  const value = useMemo(
    () => ({ status, sessionExpired, consentsRequired, clearConsentsRequired, refresh, signOut }),
    [status, sessionExpired, consentsRequired, clearConsentsRequired, refresh, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}
