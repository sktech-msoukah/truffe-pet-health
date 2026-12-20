// Disable TOTP MFA [US-006] [FR-015]: password + current code → `POST /v1/me/mfa/disable`.
import { MfaDisableRequestSchema } from '@truffe-pet-health/shared/api/me';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiClientError } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';
import { Alert, Button, OtpInput, PasswordField } from '../../components/ui/index.ts';
import { disableMfa } from './api.ts';
import { errorText } from './messages.ts';

export interface MfaDisableProps {
  onDisabled?: () => void;
}

export function MfaDisable({ onDisabled }: MfaDisableProps): ReactElement {
  const { t } = useTranslation(['settings', 'auth', 'errors']);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<{ password?: string; code?: string }>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (open) heading.current?.focus();
  }, [open]);

  function cancel(): void {
    setOpen(false);
    setPassword('');
    setCode('');
    setErrors({});
    setServerError(null);
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setServerError(null);
    const parsed = MfaDisableRequestSchema.safeParse({ password, code });
    if (!parsed.success) {
      const next: { password?: string; code?: string } = {};
      if (!password) next.password = t('errors:field.required');
      if (!/^[0-9]{6}$/.test(code)) next.code = t('errors:field.codeFormat');
      setErrors(next);
      return;
    }
    setErrors({});
    setPending(true);
    try {
      await disableMfa(parsed.data);
      setDone(true);
      setOpen(false);
      setServerError(null);
      setPassword('');
      setCode('');
      onDisabled?.();
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'INVALID_CREDENTIALS') {
        setServerError(t('errors:invalidCredentials'));
      } else {
        setServerError(errorText(t, error));
        // MFA is already off on the server (e.g. repaired from Cognito): refresh the session so the page
        // shows the real state, the same way MfaSetup does for MFA_ALREADY_ENABLED [n3].
        if (error instanceof ApiClientError && error.code === 'MFA_NOT_ENABLED') {
          void queryClient.invalidateQueries({ queryKey: queryKeys.session });
        }
      }
    } finally {
      setPending(false);
    }
  }

  if (done && !onDisabled) return <Alert tone="success">{t('settings:mfa.disabled')}</Alert>;
  if (!open) {
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {t('settings:mfa.disable')}
      </Button>
    );
  }
  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-labelledby="mfa-disable-title">
      <h3 id="mfa-disable-title" ref={heading} tabIndex={-1}>
        {t('settings:mfa.disableTitle')}
      </h3>
      <p>{t('settings:mfa.disableBody')}</p>
      <PasswordField
        label={t('auth:fields.password')}
        autoComplete="current-password"
        showLabel={t('auth:fields.showPassword')}
        hideLabel={t('auth:fields.hidePassword')}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={errors.password}
      />
      <OtpInput
        label={t('auth:fields.mfaCode')}
        value={code}
        onValueChange={setCode}
        error={errors.code}
      />
      {serverError ? <Alert tone="danger">{serverError}</Alert> : null}
      <Button
        type="submit"
        variant="danger"
        loading={pending}
        loadingLabel={t('settings:mfa.verifying')}
      >
        {t('settings:mfa.disableConfirm')}
      </Button>
      <Button variant="ghost" onClick={cancel}>
        {t('settings:mfa.cancel')}
      </Button>
    </form>
  );
}
