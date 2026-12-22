// Shell route [US-003] [US-015] [FR-033] [FR-039] [FR-041]: wires auth state and the PWA
// banners into the Layout slots (offline banner, update prompt, sign-in/up or security/sign-out
// nav items, account language persistence).
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, useNavigate } from 'react-router';
import { persistAccountLanguage } from '../api/language.ts';
import { MfaResetBanner } from '../account/MfaResetBanner.tsx';
import { ExportReadyBanner } from '../account/ExportReadyBanner.tsx';
import { useAuth } from '../auth/AuthProvider.tsx';
import { type SupportedLang } from '../i18n/index.ts';
import { OfflineBanner } from '../pwa/OfflineBanner.tsx';
import { UpdatePrompt } from '../pwa/UpdatePrompt.tsx';
import { Layout } from './Layout.tsx';

export function ShellRoute(): ReactElement {
  const { t } = useTranslation();
  const { status, signOut, account } = useAuth();
  const isStaff = (account?.staffRoles ?? []).length > 0;
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const persistLanguage = useCallback(
    (lang: SupportedLang) => persistAccountLanguage(queryClient, lang),
    [queryClient],
  );

  const onSignOut = (): void => {
    // Leave the guarded area first, otherwise RequireAuth would redirect to /sign-in.
    void navigate('/', { replace: true });
    void signOut();
  };

  const navExtra =
    status === 'signedIn' ? (
      <>
        <li>
          <NavLink to="/app/settings" className="shell-nav__link">
            {t('nav.settings')}
          </NavLink>
        </li>
        {isStaff ? (
          <li>
            <NavLink to="/admin" className="shell-nav__link">
              {t('nav.admin')}
            </NavLink>
          </li>
        ) : null}
        <li>
          <button type="button" className="shell-nav__link" onClick={onSignOut}>
            {t('nav.signOut')}
          </button>
        </li>
      </>
    ) : status === 'signedOut' ? (
      <>
        <li>
          <NavLink to="/sign-in" className="shell-nav__link">
            {t('nav.signIn')}
          </NavLink>
        </li>
        <li>
          <NavLink to="/sign-up" className="shell-nav__link">
            {t('nav.signUp')}
          </NavLink>
        </li>
      </>
    ) : null;

  return (
    <Layout
      banners={
        <>
          <OfflineBanner />
          <UpdatePrompt />
          <ExportReadyBanner />
          <MfaResetBanner />
        </>
      }
      navExtra={navExtra}
      {...(status === 'signedIn' ? { persistLanguage } : {})}
    />
  );
}
