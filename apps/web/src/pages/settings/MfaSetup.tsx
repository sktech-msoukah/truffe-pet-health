// Enable TOTP MFA [US-006] [FR-013] [FR-015] [NFR-021] [CL-09] [CL-20]: password → `POST /v1/me/mfa/setup`
// → local QR + secret → code → `POST /v1/me/mfa/enable` (password + code). The password lives in
// component state only and is cleared on success and on unmount.
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiClientError } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';
import { Alert, Button, OtpInput, PasswordField } from '../../components/ui/index.ts';
import { errorText } from './messages.ts';
import { enable, startSetup, totpIssuer, type TotpSetup } from './totp.ts';

export interface MfaSetupProps {
  /** Deployment environment: selects the issuer shown in the authenticator (`Truffe dev`). */
  env?: 'dev' | 'prod';
  /** Called once the server confirmed MFA is enabled. */
  onEnabled?: () => void;
}

export function MfaSetup({ env, onEnabled }: MfaSetupProps): ReactElement {
  const { t } = useTranslation(['settings', 'auth', 'errors', 'common']);
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  function alreadyEnabled(e: unknown): boolean {
    if (e instanceof ApiClientError && e.code === 'MFA_ALREADY_ENABLED') {
      setError(t('errors:mfaAlreadyEnabled'));
      void queryClient.invalidateQueries({ queryKey: queryKeys.session });
      return true;
    }
    return false;
  }

  async function start(event: FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setPasswordError(null);
    if (password.length === 0) {
      setPasswordError(t('errors:field.required'));
      return;
    }
    setBusy(true);
    try {
      setSetup(await startSetup(password, totpIssuer(env)));
    } catch (e) {
      if (alreadyEnabled(e)) return;
      if (e instanceof ApiClientError && e.code === 'INVALID_CREDENTIALS')
        setPasswordError(t('settings:mfa.passwordIncorrect'));
      else setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  }

  async function copy(): Promise<void> {
    if (!setup) return;
    try {
      await navigator.clipboard.writeText(setup.secret);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function verify(event: FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setCodeError(null);
    if (!/^[0-9]{6}$/.test(code)) {
      setCodeError(t('errors:field.codeFormat'));
      return;
    }
    setBusy(true);
    try {
      await enable(password, code);
      setSetup(null);
      setCode('');
      setPassword('');
      setDone(true);
      onEnabled?.();
    } catch (e) {
      if (alreadyEnabled(e)) return;
      if (e instanceof ApiClientError && e.code === 'INVALID_CREDENTIALS')
        setCodeError(t('settings:mfa.invalidCode'));
      else setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  }

  // With a parent callback, the parent owns the success message (it survives the swap) [m7].
  if (done && !onEnabled) return <Alert tone="success">{t('settings:mfa.enabled')}</Alert>;

  return (
    <div className="mfa-setup">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {setup ? (
        <form onSubmit={(e) => void verify(e)} noValidate>
          <p>{t('settings:mfa.enableStep1')}</p>
          <img src={setup.qrDataUrl} alt={t('settings:mfa.qrAlt')} width={200} height={200} />
          <p>
            {t('settings:mfa.manualKey', { secret: '' })}
            <code translate="no">{setup.secret}</code>{' '}
            <Button variant="secondary" onClick={() => void copy()}>
              {t('settings:mfa.copy')}
            </Button>
          </p>
          <p role="status" className={copied ? undefined : 'visually-hidden'}>
            {copied ? t('settings:mfa.copied') : ''}
          </p>
          <p>{t('settings:mfa.enableStep2')}</p>
          <OtpInput
            label={t('auth:fields.mfaCode')}
            value={code}
            onValueChange={setCode}
            error={codeError}
          />
          <Button type="submit" loading={busy} loadingLabel={t('settings:mfa.verifying')}>
            {t('settings:mfa.verify')}
          </Button>
        </form>
      ) : (
        <form onSubmit={(e) => void start(e)} noValidate>
          <PasswordField
            id="mfa-password"
            label={t('settings:mfa.passwordStart')}
            autoComplete="current-password"
            showLabel={t('auth:fields.showPassword')}
            hideLabel={t('auth:fields.hidePassword')}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={passwordError}
          />
          <Button type="submit" loading={busy} loadingLabel={t('common:status.loading')}>
            {t('settings:mfa.enable')}
          </Button>
        </form>
      )}
    </div>
  );
}
