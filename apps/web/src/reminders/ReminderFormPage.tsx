// Reminder form, create and edit [US-032] [US-033] [FR-087] [FR-090] [FR-091] [NFR-022]: recurrence editor, end rule,
// lead times, channels, repeat-from and notes. Validation uses the shared Zod schemas (same refines and codes as the
// server); the server issues are mapped to fields by wire code. One `Idempotency-Key` per create submission.
import { todayInZone } from '@truffe-pet-health/shared';
import { type Preferences } from '@truffe-pet-health/shared/api/account';
import { type PetSummary } from '@truffe-pet-health/shared/api/pets';
import {
  RECURRENCE_UNITS,
  REMINDER_CATEGORIES,
  type ReminderSeriesDetail,
} from '@truffe-pet-health/shared/api/reminders';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { PageHeading } from '../app/PageHeading.tsx';
import { usePreferences } from '../api/account.ts';
import { useActivePets } from '../api/pets.ts';
import {
  reminderErrorState,
  useCreateReminder,
  useEditOccurrence,
  useOccurrence,
  useIdempotencyKey,
  useReminder,
} from '../api/reminders.ts';
import {
  Alert,
  Button,
  Checkbox,
  FormErrorSummary,
  SegmentedControl,
  Select,
  TextField,
  TimeField,
  type FormErrorItem,
} from '../components/ui/index.ts';
import { useFormDraft } from '../forms/useFormDraft.ts';
import { useOfflineAwareSubmit } from '../forms/useOfflineAwareSubmit.ts';
import { OfflineNote } from '../pets/components/OfflineNote.tsx';
import {
  EMPTY_REMINDER_VALUES,
  FIELD_IDS,
  LEAD_OPTIONS,
  buildEdit,
  fieldOfPath,
  validateCreate,
  valuesFromSeries,
  type EditScope,
  type FieldIssue,
  type FieldKey,
  type RecurrenceUnitValue,
  type ReminderFormValues,
} from './reminder-form-model.ts';
import { useIssueMessage } from './useIssueMessage.ts';
import './ReminderFormPage.css';

type Translate = (key: string, options?: Record<string, unknown>) => string;
type Errors = Partial<Record<FieldKey, string>>;

const SUMMARY_ORDER: Exclude<FieldKey, 'form'>[] = [
  'petId',
  'title',
  'category',
  'dueDate',
  'dueTime',
  'every',
  'endCount',
  'endDate',
  'leadDays',
  'channels',
  'notes',
];

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function safeToday(timeZone: string): string {
  try {
    return todayInZone(timeZone);
  } catch {
    return todayInZone('UTC');
  }
}

/** Only the changed fields are kept as a draft (an untouched form is never "dirty"). */
function changedOnly(
  values: ReminderFormValues,
  initial: ReminderFormValues,
): Partial<ReminderFormValues> {
  const out: Partial<ReminderFormValues> = {};
  for (const key of Object.keys(values) as (keyof ReminderFormValues)[]) {
    if (JSON.stringify(values[key]) !== JSON.stringify(initial[key]))
      Object.assign(out, { [key]: values[key] });
  }
  return out;
}

export function ReminderFormPage(): ReactElement {
  const { seriesId } = useParams();
  return seriesId ? <EditLoader seriesId={seriesId} /> : <FormLoader detail={undefined} />;
}

function EditLoader({ seriesId }: { seriesId: string }): ReactElement {
  const { t } = useTranslation('reminders');
  const query = useReminder(seriesId);
  const [searchParams] = useSearchParams();
  const occurrenceId = searchParams.get('occurrence') ?? undefined;
  const occurrenceQuery = useOccurrence(occurrenceId);
  const [reloadKey, setReloadKey] = useState(0);
  const data = query.data;
  const picked = occurrenceQuery.data;
  // The occurrence named in the URL replaces the series' current one (its date, time, title and notes).
  const detail = useMemo<ReminderSeriesDetail | undefined>(() => {
    if (!data) return undefined;
    if (!occurrenceId || !picked) return data;
    const editable = picked.actions.includes('edit') && picked.series.seriesId === seriesId;
    return { ...data, current: editable ? picked.occurrence : null };
  }, [data, occurrenceId, picked, seriesId]);
  if (query.isPending || (occurrenceId && occurrenceQuery.isPending)) {
    return (
      <section className="reminder-form">
        <PageHeading>{t('form.titleEdit')}</PageHeading>
        <p role="status">{t('form.loading')}</p>
      </section>
    );
  }
  if (query.isError || occurrenceQuery.isError) {
    const notFound = reminderErrorState(query.error ?? occurrenceQuery.error).kind === 'not_found';
    return (
      <section className="reminder-form">
        <PageHeading>{t('form.titleEdit')}</PageHeading>
        <Alert tone="danger">{notFound ? t('form.notFound') : t('form.loadError')}</Alert>
        <div className="reminder-form__actions">
          {notFound ? null : (
            <Button
              variant="secondary"
              onClick={() => {
                void query.refetch();
                void occurrenceQuery.refetch();
              }}
            >
              {t('form.reload')}
            </Button>
          )}
          <Link to="/app/calendar">{t('form.back')}</Link>
        </div>
      </section>
    );
  }
  return (
    <FormLoader
      key={reloadKey}
      detail={detail}
      onReload={async () => {
        await query.refetch();
        if (occurrenceId) await occurrenceQuery.refetch();
        setReloadKey((n) => n + 1);
      }}
    />
  );
}

/** Waits for the pets and the preferences (time zone, default lead times) so nothing pops in late. */
function FormLoader({
  detail,
  onReload,
}: {
  detail: ReminderSeriesDetail | undefined;
  onReload?: () => Promise<void>;
}): ReactElement {
  const { t } = useTranslation('reminders');
  const prefs = usePreferences();
  const pets = useActivePets();
  const title = detail ? t('form.titleEdit') : t('form.titleNew');
  if (prefs.isPending || pets.isPending) {
    return (
      <section className="reminder-form">
        <PageHeading>{title}</PageHeading>
        <p role="status">{t('form.loading')}</p>
      </section>
    );
  }
  if (pets.isError) {
    return (
      <section className="reminder-form">
        <PageHeading>{title}</PageHeading>
        <Alert tone="danger">{t('form.loadError')}</Alert>
        <div className="reminder-form__actions">
          <Button
            variant="secondary"
            onClick={() => {
              void pets.refetch();
            }}
          >
            {t('form.reload')}
          </Button>
          <Link to="/app/calendar">{t('form.back')}</Link>
        </div>
      </section>
    );
  }
  return (
    <ReminderForm detail={detail} pets={pets.data.items} prefs={prefs.data} onReload={onReload} />
  );
}

interface ReminderFormProps {
  detail: ReminderSeriesDetail | undefined;
  pets: PetSummary[];
  prefs: Preferences | undefined;
  onReload: (() => Promise<void>) | undefined;
}

function ReminderForm({ detail, pets, prefs, onReload }: ReminderFormProps): ReactElement {
  const { t: translate } = useTranslation(['reminders', 'calendar', 'errors', 'pets']);
  const t = translate as unknown as Translate;
  const issueMessage = useIssueMessage();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const mode = detail ? 'edit' : 'create';
  const seriesId = detail?.series.seriesId ?? '';
  const recurring = detail?.series.recurring ?? false;
  const timeZone = prefs?.timeZone ?? browserTimeZone();

  const initial = useMemo<ReminderFormValues>(() => {
    if (detail) return valuesFromSeries(detail.series, detail.current);
    const wantedPet = search.get('petId') ?? '';
    const petId = pets.some((p) => p.petId === wantedPet)
      ? wantedPet
      : pets.length === 1
        ? (pets[0]?.petId ?? '')
        : '';
    return {
      ...EMPTY_REMINDER_VALUES,
      petId,
      dueDate: search.get('date') ?? safeToday(timeZone),
      leadDays: prefs ? [...prefs.notify.defaultLeadDays] : [],
      email: prefs ? prefs.notify.emailReminders : true,
    };
    // The URL only seeds the first render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, pets, prefs, timeZone]);

  const [values, setValues] = useState<ReminderFormValues>(initial);
  const [scope, setScope] = useState<EditScope>(
    recurring ? (search.get('scope') === 'following' ? 'following' : 'this') : 'following',
  );
  const [errors, setErrors] = useState<Errors>({});
  const [focusSignal, setFocusSignal] = useState(0);
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [restored, setRestored] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const idempotency = useIdempotencyKey();

  const createReminder = useCreateReminder();
  const editOccurrence = useEditOccurrence();

  const { clear } = useFormDraft<Partial<ReminderFormValues>>({
    key: detail
      ? `reminder-form-${seriesId}-${detail.current?.occurrenceId ?? ''}`
      : 'reminder-form-new',
    values: changedOnly(values, initial),
    restore: (draft) => {
      setValues((current) => ({ ...current, ...draft }));
      if (Object.keys(draft).length > 0) setRestored(true);
    },
  });

  const change = useCallback((patch: Partial<ReminderFormValues>): void => {
    setValues((current) => ({ ...current, ...patch }));
  }, []);

  // Any edit makes the next submission a new request (new Idempotency-Key).
  useEffect(() => {
    idempotency.renew();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values, scope]);

  const showIssues = useCallback(
    (issues: FieldIssue[]): void => {
      const next: Errors = {};
      for (const issue of issues) next[issue.field] ??= issueMessage(issue.code);
      setErrors(next);
      if (next.form) setServerMessage(next.form);
      setFocusSignal((n) => n + 1);
    },
    [issueMessage],
  );

  const finish = useCallback((): void => {
    clear();
    idempotency.renew();
    void navigate('/app/calendar', {
      state: { reminderForm: mode === 'create' ? 'created' : 'saved' },
    });
  }, [clear, idempotency, mode, navigate]);

  const send = useCallback(async (): Promise<void> => {
    setServerMessage(null);
    setConflict(false);
    const effectiveScope: EditScope = recurring ? scope : 'following';
    const current = detail?.current ?? null;
    let request: () => Promise<unknown>;
    if (detail) {
      if (!current) return;
      const built = buildEdit(values, initial, effectiveScope);
      if (!built.ok) {
        showIssues(built.issues);
        return;
      }
      request = () =>
        editOccurrence.mutateAsync({
          occurrenceId: current.occurrenceId,
          version: current.version,
          edit: built.edit,
        });
    } else {
      const built = validateCreate(values);
      if (!built.ok) {
        showIssues(built.issues);
        return;
      }
      request = () =>
        createReminder.mutateAsync({ body: built.input, idempotencyKey: idempotency.current() });
    }
    setErrors({});
    setSubmitting(true);
    try {
      await request();
      finish();
    } catch (error) {
      const state = reminderErrorState(error);
      if (state.kind === 'validation' && state.issues.length > 0) {
        showIssues(
          state.issues.map((issue) => ({ field: fieldOfPath(issue.path), code: issue.code })),
        );
      } else {
        if (state.kind === 'version_conflict') setConflict(true);
        else if (state.kind === 'read_only') setReadOnly(true);
        else if (state.kind === 'rate_limited') setServerMessage(t('errors:rateLimited'));
        else if (state.kind === 'unavailable') setServerMessage(t('errors:serviceUnavailable'));
        else setServerMessage(t('form.serverError'));
        setFocusSignal((n) => n + 1);
      }
    } finally {
      setSubmitting(false);
    }
  }, [
    createReminder,
    detail,
    editOccurrence,
    finish,
    idempotency,
    initial,
    recurring,
    scope,
    showIssues,
    t,
    values,
  ]);

  const offline = useOfflineAwareSubmit(send);

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void offline.submit();
  };

  const summary: FormErrorItem[] = SUMMARY_ORDER.filter((field) => errors[field]).map((field) => ({
    fieldId: FIELD_IDS[field],
    message: errors[field],
  }));

  const title = detail ? t('form.titleEdit') : t('form.titleNew');
  const back = (
    <Link to="/app/calendar" className="reminder-form__back">
      {t('form.back')}
    </Link>
  );

  if (mode === 'create' && pets.length === 0) {
    return (
      <section className="reminder-form">
        <PageHeading>{title}</PageHeading>
        <Alert tone="warning">{t('form.noActivePet')}</Alert>
        <Link to="/app/pets/new">{t('calendar:quickAdd.noActivePet')}</Link>
        {back}
      </section>
    );
  }
  if (readOnly || (detail && (!detail.current || detail.series.state !== 'active'))) {
    return (
      <section className="reminder-form">
        <PageHeading>{title}</PageHeading>
        <Alert tone="warning">{t('actionConflict')}</Alert>
        {back}
      </section>
    );
  }

  const advancedLocked = mode === 'edit' && recurring && scope === 'this';
  const interval = Math.max(1, Number(values.every) || 1);
  const unitLabel = (unit: RecurrenceUnitValue): string =>
    t(`recurrence.units.${unit}`, { count: interval });
  const emailGloballyOff = prefs ? !prefs.notify.emailReminders : false;

  return (
    <section className="reminder-form">
      <PageHeading>{title}</PageHeading>
      <div role="status">{restored ? <p>{t('pets:form.draftRestored')}</p> : null}</div>
      <form className="reminder-form__form" onSubmit={onSubmit} noValidate>
        <FormErrorSummary
          title={t('errors:validation')}
          errors={summary}
          focusSignal={focusSignal}
        />
        {conflict ? (
          <Alert tone="danger">
            <p>{t('form.conflict')}</p>
            {onReload ? (
              <Button
                variant="secondary"
                onClick={() => {
                  void onReload();
                }}
              >
                {t('form.reload')}
              </Button>
            ) : null}
          </Alert>
        ) : null}
        {serverMessage ? <Alert tone="danger">{serverMessage}</Alert> : null}
        {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}

        {recurring ? (
          <SegmentedControl
            legend={t('scope.title')}
            options={[
              { value: 'this', label: t('scope.this') },
              { value: 'following', label: t('scope.following') },
            ]}
            value={scope}
            onChange={setScope}
          />
        ) : null}

        <div className="reminder-form__section">
          <Select
            id={FIELD_IDS.petId}
            label={t('form.pet')}
            required
            requiredMarker="*"
            disabled={mode === 'edit'}
            value={values.petId}
            error={errors.petId}
            onChange={(e) => {
              change({ petId: e.target.value });
            }}
          >
            <option value="">{t('form.petPlaceholder')}</option>
            {pets.map((pet) => (
              <option key={pet.petId} value={pet.petId}>
                {pet.name}
              </option>
            ))}
          </Select>
          <TextField
            id={FIELD_IDS.title}
            label={t('form.title')}
            hint={t('form.titleHint')}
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
            id={FIELD_IDS.category}
            label={t('form.category')}
            disabled={advancedLocked}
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
          <div className="reminder-form__row">
            <TextField
              id={FIELD_IDS.dueDate}
              type="date"
              label={t('form.dueDate')}
              required
              requiredMarker="*"
              value={values.dueDate}
              error={errors.dueDate}
              onChange={(e) => {
                change({ dueDate: e.target.value });
              }}
            />
            <TimeField
              id={FIELD_IDS.dueTime}
              label={t('form.dueTime')}
              hint={t('form.dueTimeHint')}
              value={values.dueTime}
              error={errors.dueTime}
              onChange={(e) => {
                change({ dueTime: e.target.value });
              }}
            />
          </div>
        </div>

        <fieldset className="reminder-form__section" disabled={advancedLocked}>
          <SegmentedControl
            legend={t('recurrence.label')}
            options={[
              { value: 'none', label: t('recurrence.none') },
              { value: 'every', label: t('recurrence.every') },
            ]}
            value={values.repeats}
            onChange={(next) => {
              change({ repeats: next });
            }}
          />
          {values.repeats === 'every' ? (
            <>
              <div className="reminder-form__row">
                <TextField
                  id={FIELD_IDS.every}
                  label={t('recurrence.everyN')}
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={3}
                  value={values.every}
                  error={errors.every}
                  onChange={(e) => {
                    change({ every: e.target.value });
                  }}
                />
                <Select
                  label={t('recurrence.unit')}
                  value={values.unit}
                  onChange={(e) => {
                    change({ unit: e.target.value as RecurrenceUnitValue });
                  }}
                >
                  {RECURRENCE_UNITS.map((unit) => (
                    <option key={unit} value={unit}>
                      {unitLabel(unit)}
                    </option>
                  ))}
                </Select>
              </div>
              <SegmentedControl
                legend={t('recurrence.ends.label')}
                options={[
                  { value: 'never', label: t('recurrence.ends.never') },
                  { value: 'after', label: t('recurrence.ends.after') },
                  { value: 'on', label: t('recurrence.ends.on') },
                ]}
                value={values.endType}
                onChange={(next) => {
                  change({ endType: next });
                }}
              />
              {values.endType === 'after' ? (
                <TextField
                  id={FIELD_IDS.endCount}
                  label={t('recurrence.ends.count')}
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={3}
                  value={values.endCount}
                  error={errors.endCount}
                  onChange={(e) => {
                    change({ endCount: e.target.value });
                  }}
                />
              ) : null}
              {values.endType === 'on' ? (
                <TextField
                  id={FIELD_IDS.endDate}
                  type="date"
                  label={t('recurrence.ends.date')}
                  value={values.endDate}
                  error={errors.endDate}
                  onChange={(e) => {
                    change({ endDate: e.target.value });
                  }}
                />
              ) : null}
              <SegmentedControl
                legend={t('repeatFrom.label')}
                options={[
                  { value: 'completion', label: t('repeatFrom.completion') },
                  { value: 'due', label: t('repeatFrom.due') },
                ]}
                value={values.repeatFrom}
                onChange={(next) => {
                  change({ repeatFrom: next });
                }}
              />
              <p className="ui-field__hint reminder-form__hint">{t('repeatFrom.hint')}</p>
            </>
          ) : null}
        </fieldset>

        <fieldset className="reminder-form__section" disabled={advancedLocked}>
          <legend className="reminder-form__legend">{t('leadDays.label')}</legend>
          <p className="ui-field__hint reminder-form__hint" id="reminder-lead-hint">
            {t('leadDays.hint')}
          </p>
          <div className="reminder-form__checks">
            {LEAD_OPTIONS.map((days, index) => (
              <Checkbox
                key={days}
                id={`reminder-lead-${index}`}
                label={t(`leadDays.d${days}`)}
                checked={values.leadDays.includes(days)}
                {...(index === 0 && errors.leadDays ? { error: errors.leadDays } : {})}
                onChange={(e) => {
                  change({
                    leadDays: LEAD_OPTIONS.filter((d) =>
                      d === days ? e.target.checked : values.leadDays.includes(d),
                    ),
                  });
                }}
              />
            ))}
          </div>
        </fieldset>

        <fieldset className="reminder-form__section" disabled={advancedLocked}>
          <legend className="reminder-form__legend">{t('channels.label')}</legend>
          <div className="reminder-form__checks">
            <Checkbox
              id="reminder-channel-inapp"
              label={t('channels.inapp')}
              hint={t('channels.inappRequired')}
              checked
              disabled
            />
            <Checkbox
              id={FIELD_IDS.channels}
              label={t('channels.email')}
              checked={values.email}
              {...(errors.channels ? { error: errors.channels } : {})}
              {...(emailGloballyOff ? { hint: t('channels.emailOffGlobal') } : {})}
              onChange={(e) => {
                change({ email: e.target.checked });
              }}
            />
          </div>
        </fieldset>

        <fieldset className="reminder-form__section">
          <legend className="reminder-form__legend">{t('form.notes')}</legend>
          <div className={['ui-field', errors.notes ? 'ui-field--error' : ''].join(' ').trim()}>
            <label htmlFor={FIELD_IDS.notes} className="ui-field__label">
              {t('form.notes')}
            </label>
            <textarea
              id={FIELD_IDS.notes}
              className="ui-input reminder-form__textarea"
              maxLength={2000}
              value={values.notes}
              aria-invalid={errors.notes ? true : undefined}
              aria-describedby={errors.notes ? `${FIELD_IDS.notes}-error` : undefined}
              onChange={(e) => {
                change({ notes: e.target.value });
              }}
            />
            {errors.notes ? (
              <p id={`${FIELD_IDS.notes}-error`} className="ui-field__error">
                {errors.notes}
              </p>
            ) : null}
          </div>
        </fieldset>

        <OfflineNote offline={offline.offline} />
        <div className="reminder-form__actions">
          <Button
            type="submit"
            loading={submitting}
            loadingLabel={t('form.saving')}
            aria-disabled={offline.disabled || undefined}
          >
            {t('form.submit')}
          </Button>
          <Link to="/app/calendar">{t('form.cancel')}</Link>
        </div>
      </form>
    </section>
  );
}

export default ReminderFormPage;
