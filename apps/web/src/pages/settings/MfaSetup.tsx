// Enable TOTP MFA [US-006] [FR-013] [FR-015] [NFR-021]: setUpTOTP → local QR → verifyTOTPSetup →
// updateMFAPreference → `POST /v1/me/mfa/sync`.
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, OtpInput } from '../../components/ui/index.ts';
import { AuthFlowError } from '../../auth/errors.ts';
import { syncMfa } from './api.ts';
import { errorText } from './messages.ts';
import { beginTotpSetup, finishTotpSetup, totpIssuer, type TotpSetup } from './totp.ts';

export interface MfaSetupProps {
  /** Deployment environment: selects the issuer shown in the authenticator (`Truffe dev`). */
  env?: 'dev' | 'prod';
  /** Called once the server confirmed MFA is enabled. */
  onEnabled?: () => void;
}

export function MfaSetup({ env, onEnabled }: MfaSetupProps): ReactElement {
  const { t } = useTranslation(['settings', 'auth', 'errors', 'common']);
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function start(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      setSetup(await beginTotpSetup(totpIssuer(env)));
    } catch (e) {
      setError(errorText(t, e));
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
      await finishTotpSetup(code);
      await syncMfa();
      setSetup(null);
      setCode('');
      setDone(true);
      onEnabled?.();
    } catch (e) {
      if (e instanceof AuthFlowError && e.code === 'CODE_MISMATCH') setCodeError(t('settings:mfa.invalidCode'));
      else setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  }

  if (done) return <Alert tone="success">{t('settings:mfa.enabled')}</Alert>;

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
        <Button loading={busy} loadingLabel={t('common:status.loading')} onClick={() => void start()}>
          {t('settings:mfa.enable')}
        </Button>
      )}
    </div>
  );
}
