// Sign-up page [US-001] [FR-001] [FR-002] [FR-003] [FR-005] [FR-006] [FR-039] [NFR-022].
// The body is validated with the shared `SignUpRequestSchema` so client and server rules are
// identical. The response is neutral (FR-005): success always goes to the verify step.
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  SignUpAcceptedSchema,
  SignUpRequestSchema,
  type SignUpRequest,
} from '@truffe-pet-health/shared/api/auth';
import { useCallback, useState, type FormEvent, type ReactElement } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { ApiClientError, apiRequest } from '../../api/client.ts';
import {
  Alert,
  AuthCard,
  Button,
  Checkbox,
  FormErrorSummary,
  PasswordField,
  PasswordRules,
  TextField,
  type FormErrorItem,
} from '../../components/ui/index.ts';
import { useFormDraft } from '../../forms/useFormDraft.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { currentLang } from '../../i18n/index.ts';

const REQUIRED_MARK = '*';

type FieldName = 'email' | 'password' | 'acceptTerms' | 'acceptPrivacy' | 'ageConfirmed';
type FieldErrorKey =
  | 'field.required'
  | 'field.emailInvalid'
  | 'field.passwordRule'
  | 'field.passwordTooLong'
  | 'field.termsRequired'
  | 'field.privacyRequired'
  | 'field.ageRequired';

interface Draft extends Record<string, unknown> {
  email: string;
  password: string;
  acceptTerms: boolean;
  acceptPrivacy: boolean;
  ageConfirmed: boolean;
}

const FIELD_IDS: Record<FieldName, string> = {
  email: 'signup-email',
  password: 'signup-password',
  acceptTerms: 'signup-terms',
  acceptPrivacy: 'signup-privacy',
  ageConfirmed: 'signup-age',
};
const FIELD_ORDER: FieldName[] = [
  'email',
  'password',
  'acceptTerms',
  'acceptPrivacy',
  'ageConfirmed',
];

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

function codePoints(value: string): number {
  return Array.from(value).length;
}

function fieldErrorKey(field: FieldName, value: string): FieldErrorKey {
  switch (field) {
    case 'email':
      return value.trim() === '' ? 'field.required' : 'field.emailInvalid';
    case 'password':
      if (value === '') return 'field.required';
      return codePoints(value) > PASSWORD_MAX_LENGTH
        ? 'field.passwordTooLong'
        : 'field.passwordRule';
    case 'acceptTerms':
      return 'field.termsRequired';
    case 'acceptPrivacy':
      return 'field.privacyRequired';
    case 'ageConfirmed':
      return 'field.ageRequired';
  }
}

export function SignUp(): ReactElement {
  const { t, i18n } = useTranslation(['auth', 'errors']);
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [acceptPrivacy, setAcceptPrivacy] = useState(false);
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<FieldName, FieldErrorKey>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);

  // Draft: e-mail and checkboxes only; the password is passed as `sensitive` so it is never
  // stored but still triggers the update-prompt confirmation (FR-039, FR-041).
  const { clear } = useFormDraft<Draft>({
    key: 'sign-up',
    values: { email, password, acceptTerms, acceptPrivacy, ageConfirmed },
    sensitive: ['password'],
    restore: (draft) => {
      if (typeof draft.email === 'string') setEmail(draft.email);
      if (draft.acceptTerms === true) setAcceptTerms(true);
      if (draft.acceptPrivacy === true) setAcceptPrivacy(true);
      if (draft.ageConfirmed === true) setAgeConfirmed(true);
    },
  });

  const send = useCallback(async (): Promise<void> => {
    setServerError(null);
    const timeZone = browserTimeZone();
    const candidate = {
      email,
      password,
      acceptTerms,
      acceptPrivacy,
      ageConfirmed,
      locale: currentLang(i18n),
      ...(timeZone ? { timeZone } : {}),
    };
    const parsed = SignUpRequestSchema.safeParse(candidate);
    if (!parsed.success) {
      const next: Partial<Record<FieldName, FieldErrorKey>> = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (typeof field === 'string' && field in FIELD_IDS && !(field in next)) {
          const name = field as FieldName;
          next[name] = fieldErrorKey(name, name === 'email' ? email : password);
        }
      }
      setErrors(next);
      setFocusSignal((n) => n + 1);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const body: SignUpRequest = parsed.data;
      await apiRequest('/v1/auth/sign-up', {
        method: 'POST',
        body,
        schema: SignUpAcceptedSchema,
        anonymous: true,
      });
      clear();
      await navigate('/verify-email', {
        state: { fromSignUp: true, email: body.email },
      });
    } catch (error) {
      if (error instanceof ApiClientError) {
        setServerError(
          error.status === 503 || error.code === 'EMAIL_DELIVERY_UNAVAILABLE'
            ? t('errors:emailDeliveryUnavailable')
            : t(`errors:${error.messageKey}` as 'errors:unknown', {
                defaultValue: t('errors:unknown'),
              }),
        );
      } else {
        setServerError(t('errors:unknown'));
      }
      setFocusSignal((n) => n + 1);
    } finally {
      setSubmitting(false);
    }
  }, [email, password, acceptTerms, acceptPrivacy, ageConfirmed, i18n, t, clear, navigate]);

  const offline = useOfflineAwareSubmit(send);

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void offline.submit();
  };

  const message = (field: FieldName): string | undefined => {
    const key = errors[field];
    return key ? t(`errors:${key}`) : undefined;
  };

  const summary: FormErrorItem[] = FIELD_ORDER.filter((f) => errors[f]).map((f) => ({
    fieldId: FIELD_IDS[f],
    message: message(f),
  }));

  const rules = [
    {
      id: 'length',
      label: t('auth:passwordRules.length'),
      met: codePoints(password) >= PASSWORD_MIN_LENGTH,
    },
    { id: 'letter', label: t('auth:passwordRules.letter'), met: /\p{L}/u.test(password) },
    { id: 'digit', label: t('auth:passwordRules.digit'), met: /[0-9]/.test(password) },
  ];

  return (
    <AuthCard
      title={t('auth:signUp.title')}
      intro={t('auth:signUp.subtitle')}
      footer={
        <p>
          {t('auth:signUp.hasAccount')} <Link to="/sign-in">{t('auth:signUp.signInLink')}</Link>
        </p>
      }
    >
      <form onSubmit={onSubmit} noValidate className="auth-form">
        <FormErrorSummary
          title={t('errors:validation')}
          errors={summary}
          focusSignal={focusSignal}
        />
        {serverError ? <Alert tone="danger">{serverError}</Alert> : null}
        {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}
        <TextField
          id={FIELD_IDS.email}
          label={t('auth:fields.email')}
          type="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          required
          requiredMarker={REQUIRED_MARK}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={message('email')}
        />
        <PasswordField
          id={FIELD_IDS.password}
          label={t('auth:fields.password')}
          autoComplete="new-password"
          showLabel={t('auth:fields.showPassword')}
          hideLabel={t('auth:fields.hidePassword')}
          required
          requiredMarker={REQUIRED_MARK}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={message('password')}
        />
        <PasswordRules
          title={t('auth:passwordRules.title')}
          rules={rules}
          metLabel={t('auth:passwordRules.met')}
          unmetLabel={t('auth:passwordRules.unmet')}
        />
        <Checkbox
          id={FIELD_IDS.acceptTerms}
          required
          requiredMarker={REQUIRED_MARK}
          checked={acceptTerms}
          onChange={(e) => setAcceptTerms(e.target.checked)}
          error={message('acceptTerms')}
          label={
            <Trans
              t={t}
              i18nKey="auth:signUp.acceptTerms"
              components={{ terms: <Link to="/legal/terms" target="_blank" rel="noopener" /> }}
            />
          }
        />
        <Checkbox
          id={FIELD_IDS.acceptPrivacy}
          required
          requiredMarker={REQUIRED_MARK}
          checked={acceptPrivacy}
          onChange={(e) => setAcceptPrivacy(e.target.checked)}
          error={message('acceptPrivacy')}
          label={
            <Trans
              t={t}
              i18nKey="auth:signUp.acceptPrivacy"
              components={{ privacy: <Link to="/legal/privacy" target="_blank" rel="noopener" /> }}
            />
          }
        />
        <Checkbox
          id={FIELD_IDS.ageConfirmed}
          required
          requiredMarker={REQUIRED_MARK}
          checked={ageConfirmed}
          onChange={(e) => setAgeConfirmed(e.target.checked)}
          error={message('ageConfirmed')}
          label={t('auth:signUp.ageConfirmed')}
        />
        <Button
          type="submit"
          loading={submitting}
          loadingLabel={t('auth:signUp.submitting')}
          aria-disabled={offline.disabled || undefined}
        >
          {t('auth:signUp.submit')}
        </Button>
      </form>
    </AuthCard>
  );
}

export default SignUp;
