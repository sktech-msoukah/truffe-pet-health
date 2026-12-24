// Notification settings [US-008] [FR-017] [NFR-022]: email reminders, sending time (HH:mm, same
// shared schema as the server), lead times, weekly digest, import-ready emails.
import {
  LEAD_DAYS,
  NotifyPreferencesSchema,
  PreferencesUpdateSchema,
  type Preferences,
} from '@truffe-pet-health/shared/api/account';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { usePreferences } from '../../api/account.ts';
import {
  Alert,
  Button,
  Checkbox,
  FormErrorSummary,
  Switch,
  TimeField,
  type FormErrorItem,
} from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { SaveFeedback } from './SaveFeedback.tsx';
import { toUpdate, usePreferencesSave } from './usePreferencesSave.ts';

const LEAD_KEYS = {
  0: 'account:notifications.leadTime.d0',
  1: 'account:notifications.leadTime.d1',
  3: 'account:notifications.leadTime.d3',
  7: 'account:notifications.leadTime.d7',
  14: 'account:notifications.leadTime.d14',
  30: 'account:notifications.leadTime.d30',
  60: 'account:notifications.leadTime.d60',
} as const;

type Field = 'sendTime' | 'defaultLeadDays';
const IDS: Record<Field, string> = { sendTime: 'notify-time', defaultLeadDays: 'notify-lead-0' };

function NotificationForm({
  prefs,
  onReload,
}: {
  prefs: Preferences;
  onReload: () => void;
}): ReactElement {
  const { t } = useTranslation(['account', 'errors', 'common']);
  const { save, pending, conflict, serverError, saved, reset } = usePreferencesSave(prefs);
  const [notify, setNotify] = useState(prefs.notify);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [focusSignal, setFocusSignal] = useState(0);

  const submit = useOfflineAwareSubmit(async () => {
    reset();
    const parsed = NotifyPreferencesSchema.safeParse(notify);
    if (!parsed.success) {
      const found: Partial<Record<Field, string>> = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (field === 'sendTime') found.sendTime ??= t('account:preferences.invalidTime');
        else if (field === 'defaultLeadDays')
          found.defaultLeadDays ??= t('account:notifications.leadTimeError');
      }
      setErrors(found);
      setFocusSignal((n) => n + 1);
      return;
    }
    setErrors({});
    const body = PreferencesUpdateSchema.parse({ ...toUpdate(prefs), notify: parsed.data });
    await save(body);
  });

  const toggleLead = (days: number, on: boolean): void =>
    setNotify((n) => ({
      ...n,
      defaultLeadDays: LEAD_DAYS.filter((d) => (d === days ? on : n.defaultLeadDays.includes(d))),
    }));

  const summary: FormErrorItem[] = (Object.keys(IDS) as Field[])
    .filter((f) => errors[f])
    .map((f) => ({ fieldId: IDS[f], message: errors[f] }));
  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    void submit.submit();
  };

  return (
    <form onSubmit={onSubmit} noValidate>
      <FormErrorSummary title={t('errors:validation')} errors={summary} focusSignal={focusSignal} />
      <Switch
        label={t('account:notifications.emailReminders')}
        checked={notify.emailReminders}
        onCheckedChange={(emailReminders) => setNotify((n) => ({ ...n, emailReminders }))}
      />
      <TimeField
        id={IDS.sendTime}
        label={t('account:notifications.sendTime')}
        hint={t('account:notifications.sendTimeHint')}
        value={notify.sendTime}
        onChange={(e) => setNotify((n) => ({ ...n, sendTime: e.target.value }))}
        error={errors.sendTime}
      />
      <fieldset
        className="settings-fieldset"
        aria-describedby={errors.defaultLeadDays ? 'lead-error' : undefined}
      >
        <legend>{t('account:notifications.leadTimes')}</legend>
        {LEAD_DAYS.map((days, index) => (
          <Checkbox
            key={days}
            id={`notify-lead-${String(index)}`}
            label={t(LEAD_KEYS[days])}
            checked={notify.defaultLeadDays.includes(days)}
            onChange={(e) => toggleLead(days, e.target.checked)}
          />
        ))}
        {errors.defaultLeadDays ? (
          <p id="lead-error" className="ui-field__error">
            {errors.defaultLeadDays}
          </p>
        ) : null}
      </fieldset>
      <Switch
        label={t('account:notifications.weeklyDigest')}
        checked={notify.weeklyDigest}
        onCheckedChange={(weeklyDigest) => setNotify((n) => ({ ...n, weeklyDigest }))}
      />
      <Switch
        label={t('account:notifications.overdueFollowUps')}
        hint={t('account:notifications.overdueFollowUpsHint')}
        checked={notify.overdueFollowUps !== false}
        onCheckedChange={(overdueFollowUps) => setNotify((n) => ({ ...n, overdueFollowUps }))}
      />
      <Switch
        label={t('account:notifications.importReady')}
        checked={notify.importReadyEmails}
        onCheckedChange={(importReadyEmails) => setNotify((n) => ({ ...n, importReadyEmails }))}
      />
      <SaveFeedback
        offlineMessage={submit.offlineMessage}
        conflict={conflict}
        serverError={serverError}
        savedMessage={saved ? t('account:notifications.saved') : null}
        onReload={onReload}
      />
      <Button type="submit" loading={pending} disabled={submit.disabled}>
        {t('account:notifications.save')}
      </Button>
    </form>
  );
}

export function NotificationSettings(): ReactElement {
  const { t } = useTranslation(['account', 'common']);
  const query = usePreferences();
  const [generation, setGeneration] = useState(0);
  return (
    <section className="settings-page" aria-labelledby="notify-title">
      <h1 id="notify-title">{t('account:notifications.title')}</h1>
      {query.isPending ? (
        <p role="status">{t('common:status.loading')}</p>
      ) : query.isError ? (
        <>
          <Alert tone="danger">{t('account:notifications.loadError')}</Alert>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            {t('common:configError.retry')}
          </Button>
        </>
      ) : (
        <NotificationForm
          key={generation}
          prefs={query.data}
          onReload={() => {
            void query.refetch().then(() => setGeneration((n) => n + 1));
          }}
        />
      )}
    </section>
  );
}
