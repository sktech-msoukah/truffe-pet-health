// Route guard [US-003] [FR-007] [FR-011]: signed-out visitors go to /sign-in (with the
// target kept in `state.from`, and `?expired=1` after an expired session). While the
// state is unknown a status message is shown (never a blank screen).
import { type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation } from 'react-router';
import { useAuth } from './AuthProvider.tsx';

export const SIGN_IN_PATH = '/sign-in';
export const CONSENTS_PATH = '/consents';

export function RequireAuth({ children }: { children: ReactNode }): ReactElement {
  const { status, sessionExpired, consentsRequired } = useAuth();
  const location = useLocation();
  const { t } = useTranslation();

  if (status === 'unknown') {
    return (
      <p role="status" aria-live="polite">
        {t('status.loading')}
      </p>
    );
  }
  if (status === 'signedOut') {
    const to = sessionExpired ? `${SIGN_IN_PATH}?expired=1` : SIGN_IN_PATH;
    return <Navigate to={to} replace state={{ from: location }} />;
  }
  if (consentsRequired) {
    // CL-19: the account lacks its legal acceptances; record them, then come back here.
    return <Navigate to={CONSENTS_PATH} replace state={{ from: location }} />;
  }
  return <>{children}</>;
}
