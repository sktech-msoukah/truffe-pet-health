// Change email [US-009] [FR-018] [NFR-022]: step 1 requests a code (neutral answer, no account
// enumeration), step 2 confirms with the code, the password and the TOTP code when MFA is on.
// Passwords and codes live in component state only (never in drafts or storage).
import {
  EmailChangeRequestSchema,
  EmailChangeVerifyRequestSchema,
} from '@truffe-pet-health/shared/api/account';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { usePreferences, useRequestEmailChange, useVerifyEmailChange } from '../../api/account.ts';
import { ApiClientError } from '../../api/client.ts';
import { useSession } from '../../api/queries.ts';
import { getAccessToken } from '../../auth/session-core.ts';
import { useUserFormat } from '../../account/useUserFormat.ts';
import {
  Alert,
  Button,
  FormErrorSummary,
  OtpInput,
  PasswordField,
  TextField,
  type FormErrorItem,
} from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { errorText } from './messages.ts';

type Field = 'newEmail' | 'password' | 'mfaCode' | 'code';
const IDS: Record<Field, string> = {
  newEmail: 'ec-email',
  password: 'ec-password',
  mfaCode: 'ec-mfa',
  code: 'ec-code',
};

export function ChangeEmail(): ReactElement {
  const { t } = useTranslation(['account', 'auth', 'errors', 'common']);
  const { formatDateTime } = useUserFormat();
  const prefs = usePreferences();
  const session = useSession();
  const request = useRequestEmailChange();
  const verify = useVerifyEmailChange();
  const mfaEnabled = session.data?.mfaEnabled ?? false;

  const [restart, setRestart] = useState(false);
  const [requestedExpiry, setRequestedExpiry] = useState<string | null>(null);
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [neutral, setNeutral] = useState(false);
  const [changed, setChanged] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);

  const pendingView = prefs.data?.pendingEmailChange;
  const confirming = !restart && (pendingView !== undefined || requestedExpiry !== null);
  const expiry = pendingView?.expiresAt ?? requestedExpiry;

  const fail = (found: Partial<Record<Field, string>>): void => {
    setErrors(found);
    setFocusSignal((n) => n + 1);
  };
  const validationMessage = (field: string, issueCode: string): string => {
    if (field === 'newEmail') return t('errors:field.emailInvalid');
    if (field === 'code') return t('errors:field.codeFormat');
    if (field === 'mfaCode') return t('account:email.mfaRequired');
    return issueCode === 'too_big' ? t('errors:field.passwordTooLong') : t('errors:field.required');
  };
  const collect = (issues: readonly { path: PropertyKey[]; code: string }[]): void => {
    const found: Partial<Record<Field, string>> = {};
    for (const issue of issues) {
      const field = issue.path[0] as Field;
      found[field] ??= validationMessage(field, issue.code);
    }
    fail(found);
  };

  const submitRequest = useOfflineAwareSubmit(async () => {
    setServerError(null);
    setNeutral(false);
    const parsed = EmailChangeRequestSchema.safeParse({
      newEmail: newEmail.trim(),
      password,
      ...(mfaEnabled ? { mfaCode } : {}),
    });
    if (!parsed.success || (mfaEnabled && mfaCode === '')) {
      if (!parsed.success) collect(parsed.error.issues);
      else fail({ mfaCode: t('account:email.mfaRequired') });
      return;
    }
    setErrors({});
    try {
      const accepted = await request.mutateAsync(parsed.data);
      setRequestedExpiry(accepted.expiresAt);
      setRestart(false);
      setNeutral(true);
      setPassword('');
      setMfaCode('');
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'INVALID_CREDENTIALS') {
        fail({ password: t('account:email.wrongPassword') });
      } else {
        setServerError(errorText(t, error));
      }
    }
  });

  const submitVerify = useOfflineAwareSubmit(async () => {
    setServerError(null);
    const parsed = EmailChangeVerifyRequestSchema.safeParse({
      code,
      password,
      ...(mfaEnabled ? { mfaCode } : {}),
    });
    if (!parsed.success || (mfaEnabled && mfaCode === '')) {
      if (!parsed.success) collect(parsed.error.issues);
      else fail({ mfaCode: t('account:email.mfaRequired') });
      return;
    }
    setErrors({});
    try {
      await verify.mutateAsync(parsed.data);
      await getAccessToken(true);
      setChanged(true);
      setNeutral(false);
      setRequestedExpiry(null);
      setRestart(true);
      setNewEmail('');
      setCode('');
      setPassword('');
      setMfaCode('');
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'INVALID_CREDENTIALS') {
        fail({ password: t('account:email.wrongPassword') });
      } else if (error instanceof ApiClientError && error.code === 'INVALID_VERIFICATION_CODE') {
        fail({ code: t('account:email.invalidCode') });
      } else if (error instanceof ApiClientError && error.status === 409) {
        setServerError(t('account:email.conflict'));
      } else {
        setServerError(errorText(t, error));
      }
    }
  });

  const summary: FormErrorItem[] = (Object.keys(IDS) as Field[])
    .filter((f) => errors[f])
    .map((f) => ({ fieldId: IDS[f], message: errors[f] }));
  const secondFactor = mfaEnabled ? (
    <OtpInput
      id={IDS.mfaCode}
      label={t('account:email.mfaCode')}
      value={mfaCode}
      onValueChange={setMfaCode}
      error={errors.mfaCode}
    />
  ) : null;
  const passwordField = (
    <PasswordField
      id={IDS.password}
      label={t('account:email.password')}
      autoComplete="current-password"
      showLabel={t('auth:fields.showPassword')}
      hideLabel={t('auth:fields.hidePassword')}
      value={password}
      onChange={(e) => setPassword(e.target.value)}
      error={errors.password}
    />
  );
  const offline = (confirming ? submitVerify : submitRequest).offlineMessage;

  return (
    <section aria-labelledby="email-title" className="settings-section">
      <h2 id="email-title">{t('account:email.title')}</h2>
      <div role="status" aria-live="polite">
        {changed ? <Alert tone="success">{t('account:email.changed')}</Alert> : null}
        {neutral ? <Alert tone="info">{t('account:email.requested')}</Alert> : null}
        {offline ? <Alert tone="warning">{offline}</Alert> : null}
      </div>
      {serverError ? <Alert tone="danger">{serverError}</Alert> : null}
      {confirming ? (
        <form
          noValidate
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void submitVerify.submit();
          }}
        >
          <h3>{t('account:email.confirmTitle')}</h3>
          {expiry ? (
            <p>
              {t('account:email.pending', {
                email: pendingView?.newEmailMasked ?? '…',
                date: formatDateTime(expiry),
              })}
            </p>
          ) : null}
          <FormErrorSummary
            title={t('errors:validation')}
            errors={summary}
            focusSignal={focusSignal}
          />
          <OtpInput
            id={IDS.code}
            label={t('account:email.codeLabel')}
            value={code}
            onValueChange={setCode}
            error={errors.code}
          />
          {passwordField}
          {secondFactor}
          <Button
            type="submit"
            loading={verify.isPending}
            loadingLabel={t('account:email.confirming')}
            disabled={submitVerify.disabled}
          >
            {t('account:email.confirm')}
          </Button>{' '}
          <Button
            variant="ghost"
            onClick={() => {
              setRestart(true);
              setNeutral(false);
              setErrors({});
            }}
          >
            {t('account:email.restart')}
          </Button>
        </form>
      ) : (
        <form
          noValidate
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void submitRequest.submit();
          }}
        >
          <FormErrorSummary
            title={t('errors:validation')}
            errors={summary}
            focusSignal={focusSignal}
          />
          <TextField
            id={IDS.newEmail}
            type="email"
            autoComplete="email"
            label={t('account:email.newEmail')}
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            error={errors.newEmail}
          />
          {passwordField}
          {secondFactor}
          <Button
            type="submit"
            loading={request.isPending}
            loadingLabel={t('account:email.submitting')}
            disabled={submitRequest.disabled}
          >
            {t('account:email.submit')}
          </Button>
        </form>
      )}
    </section>
  );
}
