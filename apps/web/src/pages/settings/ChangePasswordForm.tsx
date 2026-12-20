// Change password [US-005] [FR-012] [FR-002]: `POST /v1/me/password`, validated with the shared schema.
import { ChangePasswordRequestSchema } from '@truffe-pet-health/shared/api/me';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiClientError } from '../../api/client.ts';
import {
  Alert,
  Button,
  FormErrorSummary,
  PasswordField,
  type FormErrorItem,
} from '../../components/ui/index.ts';
import { changePassword } from './api.ts';
import { errorText } from './messages.ts';

type FieldName = 'currentPassword' | 'newPassword' | 'confirm';
const FIELD_IDS: Record<FieldName, string> = {
  currentPassword: 'pw-current',
  newPassword: 'pw-new',
  confirm: 'pw-confirm',
};

export function ChangePasswordForm(): ReactElement {
  const { t } = useTranslation(['settings', 'auth', 'errors']);
  const [values, setValues] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [pending, setPending] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);

  const set = (name: FieldName) => (e: { target: { value: string } }) =>
    setValues((v) => ({ ...v, [name]: e.target.value }));

  async function onSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setSuccess(false);
    setServerError(null);
    const found: Partial<Record<FieldName, string>> = {};
    const { currentPassword, newPassword, confirm } = values;
    const parsed = ChangePasswordRequestSchema.safeParse({ currentPassword, newPassword });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = issue.path[0] as FieldName;
        if (found[field]) continue;
        if (field === 'currentPassword') found[field] = t('errors:field.required');
        else
          found[field] =
            issue.code === 'too_big'
              ? t('errors:field.passwordTooLong')
              : t('errors:field.passwordRule');
      }
    }
    if (!found.newPassword && confirm !== newPassword)
      found.confirm = t('errors:field.passwordMismatch');
    setErrors(found);
    if (Object.keys(found).length > 0 || !parsed.success) {
      setFocusSignal((n) => n + 1);
      return;
    }
    setPending(true);
    try {
      await changePassword(parsed.data);
      setValues({ currentPassword: '', newPassword: '', confirm: '' });
      setSuccess(true);
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'INVALID_CREDENTIALS') {
        setErrors({ currentPassword: t('settings:password.wrongCurrent') });
        setFocusSignal((n) => n + 1);
      } else {
        setServerError(errorText(t, error));
      }
    } finally {
      setPending(false);
    }
  }

  const summary: FormErrorItem[] = (Object.keys(FIELD_IDS) as FieldName[])
    .filter((f) => errors[f])
    .map((f) => ({ fieldId: FIELD_IDS[f], message: errors[f] }));

  return (
    <section aria-labelledby="pw-title" className="settings-section">
      <h2 id="pw-title">{t('settings:password.title')}</h2>
      <form onSubmit={(e) => void onSubmit(e)} noValidate>
        <FormErrorSummary
          title={t('errors:validation')}
          errors={summary}
          focusSignal={focusSignal}
        />
        <PasswordField
          id={FIELD_IDS.currentPassword}
          label={t('settings:password.current')}
          autoComplete="current-password"
          showLabel={t('auth:fields.showPassword')}
          hideLabel={t('auth:fields.hidePassword')}
          value={values.currentPassword}
          onChange={set('currentPassword')}
          error={errors.currentPassword}
        />
        <PasswordField
          id={FIELD_IDS.newPassword}
          label={t('settings:password.new')}
          autoComplete="new-password"
          showLabel={t('auth:fields.showPassword')}
          hideLabel={t('auth:fields.hidePassword')}
          value={values.newPassword}
          onChange={set('newPassword')}
          error={errors.newPassword}
        />
        <PasswordField
          id={FIELD_IDS.confirm}
          label={t('settings:password.confirm')}
          autoComplete="new-password"
          showLabel={t('auth:fields.showPassword')}
          hideLabel={t('auth:fields.hidePassword')}
          value={values.confirm}
          onChange={set('confirm')}
          error={errors.confirm}
        />
        {serverError ? <Alert tone="danger">{serverError}</Alert> : null}
        {success ? <Alert tone="success">{t('settings:password.success')}</Alert> : null}
        <Button type="submit" loading={pending} loadingLabel={t('settings:password.submitting')}>
          {t('settings:password.submit')}
        </Button>
      </form>
    </section>
  );
}
