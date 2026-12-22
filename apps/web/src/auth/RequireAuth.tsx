// Route guard [US-003] [FR-007] [FR-011] [US-013] [US-014] [FR-029] [FR-031]: signed-out visitors go to
// /sign-in (with the target kept in `state.from`, and `?expired=1` after an expired session). While the
// state is unknown a status message is shown (never a blank screen). Signed-in users with pending legal
// documents see the acceptance gate (or limited mode when declined), then the DISC-1 gate, before any page.
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation } from 'react-router';
import { AcceptanceGate } from '../account/AcceptanceGate.tsx';
import { Disc1Gate } from '../account/Disc1Gate.tsx';
import { PRIVACY_SETTINGS_PATH } from '../account/ExportReadyBanner.tsx';
import { LimitedMode } from '../account/LimitedMode.tsx';
import { Banner } from '../components/ui/index.ts';
import { useAuth } from './AuthProvider.tsx';

export const SIGN_IN_PATH = '/sign-in';
export const CONSENTS_PATH = '/consents';

export function RequireAuth({ children }: { children: ReactNode }): ReactElement {
  const {
    status,
    sessionExpired,
    consentsRequired,
    acceptanceRequired,
    account,
    clearAcceptanceRequired,
  } = useAuth();
  const location = useLocation();
  const { t } = useTranslation(['common', 'legal']);
  const [declined, setDeclined] = useState(false);

  const pending = account?.pendingAcceptances ?? [];
  const staleFlag = status === 'signedIn' && acceptanceRequired && account && pending.length === 0;
  useEffect(() => {
    // The 409 flag outlived the pending list (already accepted elsewhere): drop it.
    if (staleFlag) clearAcceptanceRequired();
  }, [staleFlag, clearAcceptanceRequired]);

  if (status === 'unknown') {
    return (
      <p role="status" aria-live="polite">
        {t('common:status.loading')}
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
  if (acceptanceRequired) {
    if (!account || pending.length === 0) {
      return (
        <p role="status" aria-live="polite">
          {t('common:status.loading')}
        </p>
      );
    }
    const documents = pending.filter((p) => p.docType !== 'disc1');
    const disc1 = pending.find((p) => p.docType === 'disc1');
    if (documents.length > 0) {
      if (!declined) {
        return (
          <AcceptanceGate
            pending={documents}
            onAccepted={clearAcceptanceRequired}
            onDecline={() => {
              setDeclined(true);
            }}
          />
        );
      }
      if (location.pathname !== PRIVACY_SETTINGS_PATH) {
        return (
          <LimitedMode
            onReview={() => {
              setDeclined(false);
            }}
          />
        );
      }
      return (
        <>
          <Banner tone="warning" label={t('legal:limited.title')}>
            {t('legal:limited.banner')}
          </Banner>
          {children}
        </>
      );
    }
    if (disc1) return <Disc1Gate item={disc1} onAccepted={clearAcceptanceRequired} />;
  }
  return <>{children}</>;
}
