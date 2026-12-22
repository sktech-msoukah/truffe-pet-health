// Security settings page [US-005] [US-006] [US-016] [FR-010] [FR-012] [FR-013] [FR-015] [FR-038] [US-009] [FR-018] [NFR-022].
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { queryKeys, useSession } from '../../api/queries.ts';
import { Alert, Button } from '../../components/ui/index.ts';
import { ChangeEmail } from './ChangeEmail.tsx';
import { ChangePasswordForm } from './ChangePasswordForm.tsx';
import { InstallApp } from './InstallApp.tsx';
import { MfaDisable } from './MfaDisable.tsx';
import { MfaSetup } from './MfaSetup.tsx';
import { SignOutAll } from './SignOutAll.tsx';

export interface SecuritySettingsProps {
  /** Deployment environment (runtime config `env`): TOTP issuer `Truffe` / `Truffe dev`. */
  env?: 'dev' | 'prod';
}

export function SecuritySettings({ env }: SecuritySettingsProps): ReactElement {
  const { t } = useTranslation(['settings', 'errors', 'common']);
  const queryClient = useQueryClient();
  const session = useSession();
  const [notice, setNotice] = useState<string | null>(null);
  const refreshSession = (message: string) => (): void => {
    setNotice(message);
    void queryClient.invalidateQueries({ queryKey: queryKeys.session });
  };

  return (
    <section className="settings-page" aria-labelledby="security-title">
      <h1 id="security-title">{t('settings:security.title')}</h1>
      <ChangePasswordForm />
      <ChangeEmail />
      <section aria-labelledby="mfa-title" className="settings-section">
        <h2 id="mfa-title">{t('settings:mfa.title')}</h2>
        <p>{t('settings:mfa.body')}</p>
        {/* Persistent live region: the success message survives the Enable/Disable swap [m7]. */}
        <div role="status" aria-live="polite">
          {notice ? <Alert tone="success">{notice}</Alert> : null}
        </div>
        {session.isPending ? (
          <p role="status">{t('common:status.loading')}</p>
        ) : session.isError ? (
          <>
            <Alert tone="danger">{t('errors:unknown')}</Alert>
            <Button variant="secondary" onClick={() => void session.refetch()}>
              {t('common:configError.retry')}
            </Button>
          </>
        ) : (
          <>
            <p>
              {session.data.mfaEnabled ? t('settings:mfa.statusOn') : t('settings:mfa.statusOff')}
            </p>
            {session.data.mfaEnabled ? (
              <MfaDisable onDisabled={refreshSession(t('settings:mfa.disabled'))} />
            ) : (
              <MfaSetup
                {...(env ? { env } : {})}
                onEnabled={refreshSession(t('settings:mfa.enabled'))}
              />
            )}
            <p>{t('settings:mfa.lost', { supportEmail: t('settings:mfa.supportEmail') })}</p>
          </>
        )}
      </section>
      <SignOutAll />
      <InstallApp />
    </section>
  );
}
