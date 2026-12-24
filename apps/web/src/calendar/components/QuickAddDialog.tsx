// Quick add [US-032] [FR-087] [FR-090] [NFR-022]: a one-time reminder from a day cell or the Add button. Lead times
// and the email channel come from the account's notification defaults (`notify.defaultLeadDays`); the full form
// ("More options") carries the date and the pet in the URL. Mounted by the calendar only while open.
import { todayInZone } from '@truffe-pet-health/shared';
import { REMINDER_CATEGORIES } from '@truffe-pet-health/shared/api/reminders';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { usePreferences } from '../../api/account.ts';
import { useActivePets } from '../../api/pets.ts';
import { reminderErrorState, useCreateReminder, useIdempotencyKey } from '../../api/reminders.ts';
import {
  Alert,
  Button,
  Dialog,
  FormErrorSummary,
  Select,
  TextField,
  type FormErrorItem,
} from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { OfflineNote } from '../../pets/components/OfflineNote.tsx';
import {
  EMPTY_REMINDER_VALUES,
  FIELD_IDS,
  fieldOfPath,
  validateCreate,
  type FieldIssue,
  type FieldKey,
  type ReminderFormValues,
} from '../../reminders/reminder-form-model.ts';
import { useIssueMessage } from '../../reminders/useIssueMessage.ts';
import '../../reminders/ReminderFormPage.css';

export interface QuickAddDialogProps {
  /** Local date `YYYY-MM-DD` of the clicked day cell (default: today in the account zone). */
  date?: string;
  /** Pet preselected (for example the calendar filter holds a single pet). */
  petId?: string;
  onClose: () => void;
  /** Called after the reminder was created, before `onClose` (the calendar announces the success). */
  onCreated?: () => void;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;
type Errors = Partial<Record<FieldKey, string>>;
const FIELDS: Exclude<FieldKey, 'form'>[] = ['petId', 'title', 'category', 'dueDate'];

function safeToday(timeZone: string | undefined): string {
  try {
    return todayInZone(timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return todayInZone('UTC');
  }
}

export function QuickAddDialog({
  date,
  petId,
  onClose,
  onCreated,
}: QuickAddDialogProps): ReactElement {
  const { t: translate } = useTranslation(['calendar', 'reminders', 'errors']);
  const t = translate as unknown as Translate;
  const issueMessage = useIssueMessage();
  const prefs = usePreferences();
  const pets = useActivePets();
  const createReminder = useCreateReminder();
  const idempotency = useIdempotencyKey();
  const titleRef = useRef<HTMLInputElement>(null);

  const ready = !prefs.isPending && !pets.isPending;
  const items = useMemo(() => pets.data?.items ?? [], [pets.data]);
  const [edits, setEdits] = useState<Partial<ReminderFormValues>>({});
  const [errors, setErrors] = useState<Errors>({});
  const [focusSignal, setFocusSignal] = useState(0);
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Defaults come from the props, the pets and the account preferences; the user's edits sit on top of them.
  const defaults = useMemo<ReminderFormValues>(() => {
    const wanted = petId && items.some((p) => p.petId === petId) ? petId : '';
    return {
      ...EMPTY_REMINDER_VALUES,
      petId: wanted || (items.length === 1 ? (items[0]?.petId ?? '') : ''),
      dueDate: date ?? safeToday(prefs.data?.timeZone),
      leadDays: prefs.data ? [...prefs.data.notify.defaultLeadDays] : [],
      email: prefs.data ? prefs.data.notify.emailReminders : true,
    };
  }, [date, items, petId, prefs.data]);
  const values = useMemo<ReminderFormValues>(() => ({ ...defaults, ...edits }), [defaults, edits]);

  useEffect(() => {
    if (ready) titleRef.current?.focus();
  }, [ready]);

  const change = useCallback(
    (patch: Partial<ReminderFormValues>): void => {
      setEdits((current) => ({ ...current, ...patch }));
      idempotency.renew();
    },
    [idempotency],
  );

  const showIssues = useCallback(
    (issues: FieldIssue[]): void => {
      const next: Errors = {};
      for (const issue of issues) next[issue.field] ??= issueMessage(issue.code);
      setErrors(next);
      setServerMessage(next.form ?? null);
      setFocusSignal((n) => n + 1);
    },
    [issueMessage],
  );

  const send = useCallback(async (): Promise<void> => {
    setServerMessage(null);
    const built = validateCreate(values);
    if (!built.ok) {
      showIssues(built.issues);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      await createReminder.mutateAsync({
        body: built.input,
        idempotencyKey: idempotency.current(),
      });
      idempotency.renew();
      onCreated?.();
      onClose();
    } catch (error) {
      const state = reminderErrorState(error);
      if (state.kind === 'validation' && state.issues.length > 0) {
        showIssues(
          state.issues.map((issue) => ({ field: fieldOfPath(issue.path), code: issue.code })),
        );
      } else if (state.kind === 'rate_limited') setServerMessage(t('errors:rateLimited'));
      else if (state.kind === 'unavailable') setServerMessage(t('errors:serviceUnavailable'));
      else if (state.kind === 'read_only') setServerMessage(t('reminders:actionConflict'));
      else setServerMessage(t('reminders:form.serverError'));
    } finally {
      setSubmitting(false);
    }
  }, [createReminder, idempotency, onClose, onCreated, showIssues, t, values]);

  const offline = useOfflineAwareSubmit(send);

  const summary: FormErrorItem[] = FIELDS.filter((field) => errors[field]).map((field) => ({
    fieldId: FIELD_IDS[field],
    message: errors[field],
  }));

  const more = new URLSearchParams();
  if (values.dueDate) more.set('date', values.dueDate);
  if (values.petId) more.set('petId', values.petId);
  const noPets = ready && items.length === 0;
  const formId = 'reminder-quick-add-form';

  return (
    <Dialog
      open
      onClose={onClose}
      busy={submitting}
      title={date ? t('quickAdd.forDay', { date }) : t('quickAdd.title')}
      initialFocusRef={titleRef}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('quickAdd.cancel')}
          </Button>
          {noPets ? null : (
            <Button
              type="submit"
              form={formId}
              loading={submitting}
              loadingLabel={t('quickAdd.saving')}
              disabled={!ready}
              aria-disabled={offline.disabled || undefined}
            >
              {t('quickAdd.submit')}
            </Button>
          )}
        </>
      }
    >
      <div role="status">{ready ? null : <p>{t('reminders:form.loading')}</p>}</div>
      {pets.isError ? <Alert tone="danger">{t('reminders:form.loadError')}</Alert> : null}
      {noPets ? (
        <Alert tone="warning">
          <p>{t('quickAdd.noActivePet')}</p>
          <Link to="/app/pets/new">{t('reminders:form.noActivePet')}</Link>
        </Alert>
      ) : null}
      {ready && !noPets ? (
        <form
          id={formId}
          className="reminder-quick-add"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void offline.submit();
          }}
        >
          <FormErrorSummary
            title={t('errors:validation')}
            errors={summary}
            focusSignal={focusSignal}
          />
          {serverMessage ? <Alert tone="danger">{serverMessage}</Alert> : null}
          {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}
          <TextField
            ref={titleRef}
            id={FIELD_IDS.title}
            label={t('reminders:form.title')}
            hint={t('reminders:form.titleHint')}
            required
            requiredMarker="*"
            autoComplete="off"
            maxLength={120}
            value={values.title}
            error={errors.title}
            onChange={(e) => {
              change({ title: e.target.value });
            }}
          />
          <Select
            id={FIELD_IDS.petId}
            label={t('reminders:form.pet')}
            required
            requiredMarker="*"
            value={values.petId}
            error={errors.petId}
            onChange={(e) => {
              change({ petId: e.target.value });
            }}
          >
            <option value="">{t('reminders:form.petPlaceholder')}</option>
            {items.map((pet) => (
              <option key={pet.petId} value={pet.petId}>
                {pet.name}
              </option>
            ))}
          </Select>
          <Select
            id={FIELD_IDS.category}
            label={t('reminders:form.category')}
            value={values.category}
            error={errors.category}
            onChange={(e) => {
              change({ category: e.target.value as ReminderFormValues['category'] });
            }}
          >
            {REMINDER_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {t(`calendar:category.${category}`)}
              </option>
            ))}
          </Select>
          <TextField
            id={FIELD_IDS.dueDate}
            type="date"
            label={t('reminders:form.dueDate')}
            required
            requiredMarker="*"
            value={values.dueDate}
            error={errors.dueDate}
            onChange={(e) => {
              change({ dueDate: e.target.value });
            }}
          />
          <OfflineNote offline={offline.offline} />
          <Link
            className="reminder-quick-add__more"
            to={`/app/reminders/new?${more.toString()}`}
            onClick={onClose}
          >
            {t('quickAdd.moreOptions')}
          </Link>
        </form>
      ) : null}
    </Dialog>
  );
}

export default QuickAddDialog;
