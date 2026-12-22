// Delete-account UI [US-011] [FR-023] [FR-025] [NFR-022]: a `Dialog` asks for the password, the TOTP code
// when MFA is on and an "I understand" checkbox. On 202: local sign-out, then the public confirmation page.
import { DeletionRequestSchema } from '@truffe-pet-health/shared/api/account';
import { useId, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useRequestDeletion } from '../../api/account.ts';
import { ApiClientError } from '../../api/client.ts';
import { useAuth } from '../../auth/AuthProvider.tsx';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  FormErrorSummary,
  OtpInput,
  PasswordField,
  type FormErrorItem,
} from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { errorText } from './messages.ts';

export const ACCOUNT_DELETED_PATH = '/account-deleted';

interface FieldErrors {
  password?: string;
  mfaCode?: string;
  confirm?: string;
}

export function DeleteAccount(): ReactElement {
  const { t } = useTranslation(['account', 'auth', 'errors']);
  const { account, signOut } = useAuth();
  const navigate = useNavigate();
  const deletion = useRequestDeletion();
  const formId = useId();
  const ids = {
    password: `${formId}-password`,
    mfaCode: `${formId}-code`,
    confirm: `${formId}-ok`,
  };
  // The code field also appears when the API asks for it (profile/Cognito drift, code-review m8).
  const [codeRequired, setCodeRequired] = useState(false);
  const mfaEnabled = account?.mfaEnabled === true || codeRequired;
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);

  const busy = deletion.isPending;

  function close(): void {
    if (busy) return;
    setOpen(false);
    setPassword('');
    setCode('');
    setUnderstood(false);
    setErrors({});
    setServerError(null);
    setCodeRequired(false);
  }

  const send = async (): Promise<void> => {
    setServerError(null);
    const next: FieldErrors = {};
    if (!password) next.password = t('errors:field.required');
    if (mfaEnabled && !/^[0-9]{6}$/.test(code)) next.mfaCode = t('errors:field.codeFormat');
    if (!understood) next.confirm = t('account:deletion.understandRequired');
    const parsed = DeletionRequestSchema.safeParse({
      password,
      confirm: understood,
      ...(mfaEnabled ? { mfaCode: code } : {}),
    });
    if (Object.keys(next).length > 0 || !parsed.success) {
      setErrors(next);
      setFocusSignal((n) => n + 1);
      return;
    }
    setErrors({});
    try {
      await deletion.mutateAsync(parsed.data);
    } catch (error) {
      if (
        error instanceof ApiClientError &&
        error.status === 400 &&
        error.details?.reason === 'mfa_code_required'
      ) {
        setCodeRequired(true);
        setServerError(t('account:email.mfaRequired'));
        setFocusSignal((n) => n + 1);
        return;
      }
      setServerError(
        error instanceof ApiClientError && error.code === 'INVALID_CREDENTIALS'
          ? t('account:deletion.invalidCredentials')
          : errorText(t, error),
      );
      setFocusSignal((n) => n + 1);
      return;
    }
    // Leave the guarded area first, otherwise RequireAuth would redirect to /sign-in.
    await navigate(ACCOUNT_DELETED_PATH, { replace: true });
    await signOut();
  };
  const offline = useOfflineAwareSubmit(send);

  const summary: FormErrorItem[] = [
    ...(errors.password ? [{ fieldId: ids.password, message: errors.password }] : []),
    ...(errors.mfaCode ? [{ fieldId: ids.mfaCode, message: errors.mfaCode }] : []),
    ...(errors.confirm ? [{ fieldId: ids.confirm, message: errors.confirm }] : []),
  ];

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void offline.submit();
  }

  return (
    <section aria-labelledby="delete-title" className="settings-section">
      <h2 id="delete-title">{t('account:deletion.title')}</h2>
      <p>{t('account:deletion.warning')}</p>
      <Button
        variant="danger"
        onClick={() => {
          setOpen(true);
        }}
      >
        {t('account:hub.deleteAccount')}
      </Button>
      <Dialog
        open={open}
        onClose={close}
        busy={busy}
        title={t('account:deletion.dialogTitle')}
        description={t('account:deletion.dialogDescription')}
        actions={
          <>
            <Button variant="ghost" onClick={close} disabled={busy}>
              {t('account:deletion.cancel')}
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="danger"
              loading={busy}
              loadingLabel={t('account:deletion.deleting')}
              aria-disabled={offline.disabled || undefined}
            >
              {t('account:deletion.confirmButton')}
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={onSubmit} noValidate>
          <FormErrorSummary
            title={t('errors:validation')}
            errors={summary}
            focusSignal={focusSignal}
          />
          <PasswordField
            id={ids.password}
            label={t('auth:fields.password')}
            autoComplete="current-password"
            showLabel={t('auth:fields.showPassword')}
            hideLabel={t('auth:fields.hidePassword')}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
            error={errors.password}
          />
          {mfaEnabled ? (
            <OtpInput
              id={ids.mfaCode}
              label={t('auth:fields.mfaCode')}
              value={code}
              onValueChange={setCode}
              error={errors.mfaCode}
            />
          ) : null}
          <Checkbox
            id={ids.confirm}
            checked={understood}
            onChange={(e) => {
              setUnderstood(e.target.checked);
            }}
            label={t('account:deletion.understand')}
            error={errors.confirm}
          />
          {serverError ? <Alert tone="danger">{serverError}</Alert> : null}
          {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}
        </form>
      </Dialog>
    </section>
  );
}
