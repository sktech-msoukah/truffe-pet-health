// Record form, create and edit [US-024..US-029] [FR-062..FR-078] [FR-093] [FR-213] [NFR-022]: category picker, the
// subforms per category, validation with the shared Zod schemas (same refines and codes as the server), server issues
// mapped to fields, the future-date offers, the echinococcus warning before saving and the 409 conflict dialog.
// One `Idempotency-Key` per create submission; `If-Match` on edit. FR-079: condition fields are never interpreted.
import { todayInZone } from '@truffe-pet-health/shared';
import { type PetDetail } from '@truffe-pet-health/shared/api/pets';
import {
  RecordViewSchema,
  type RecordCategoryValue,
  type RecordView,
} from '@truffe-pet-health/shared/api/records';
import { HEALTH_RECORD_CATEGORIES } from '@truffe-pet-health/shared/model/keys';
import { RecordPrefillSchema } from '@truffe-pet-health/shared/api/reminders';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { PageHeading } from '../app/PageHeading.tsx';
import { usePreferences } from '../api/account.ts';
import { usePet } from '../api/pets.ts';
import {
  recordErrorState,
  useCreateRecord,
  useIdempotencyKey,
  useRecord,
  useUpdateRecord,
  type RecordCreateBody,
  type RecordPatchBody,
} from '../api/records.ts';
import {
  Alert,
  Button,
  FormErrorSummary,
  Select,
  TextField,
  type FormErrorItem,
} from '../components/ui/index.ts';
import { useFormDraft } from '../forms/useFormDraft.ts';
import { useOfflineAwareSubmit } from '../forms/useOfflineAwareSubmit.ts';
import { OfflineNote } from '../pets/components/OfflineNote.tsx';
import { useIssueMessage } from '../reminders/useIssueMessage.ts';
import { AntiparasiticFields } from './forms/AntiparasiticFields.tsx';
import { ConditionFields } from './forms/ConditionFields.tsx';
import {
  EMPTY_VALUES,
  FIELDS,
  buildPatchBody,
  fieldId,
  fieldOfPath,
  valuesFromRecord,
  validateCreate,
  validatePatch,
  type Errors,
  type FieldIssue,
  type FormContext,
  type FormValues,
} from './forms/form-model.ts';
import { ConflictDialog } from './components/ConflictDialog.tsx';
import { MedicationFields } from './forms/MedicationFields.tsx';
import { VaccinationFields } from './forms/VaccinationFields.tsx';
import { VisitFields } from './forms/VisitFields.tsx';
import { useT } from './forms/useT.ts';
import './RecordFormPage.css';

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
function changedOnly(values: FormValues, initial: FormValues): Partial<FormValues> {
  const out: Partial<FormValues> = {};
  for (const key of Object.keys(values) as (keyof FormValues)[]) {
    if (JSON.stringify(values[key]) !== JSON.stringify(initial[key]))
      Object.assign(out, { [key]: values[key] });
  }
  return out;
}

export function RecordFormPage(): ReactElement {
  const { petId = '', recordId } = useParams();
  return <Loader petId={petId} recordId={recordId} />;
}

function Shell({ title, children }: { title: string; children: React.ReactNode }): ReactElement {
  return (
    <section className="record-form">
      <PageHeading>{title}</PageHeading>
      {children}
    </section>
  );
}

function Loader({
  petId,
  recordId,
}: {
  petId: string;
  recordId: string | undefined;
}): ReactElement {
  const t = useT();
  const editing = recordId !== undefined;
  const title = t(editing ? 'records:form.titleEdit' : 'records:form.titleNew');
  const pet = usePet(petId);
  const prefs = usePreferences();
  const record = useRecord(petId, recordId);
  const [reloadKey, setReloadKey] = useState(0);
  const back = recordId ? `/app/pets/${petId}/records/${recordId}` : `/app/pets/${petId}/records`;
  if (pet.isPending || prefs.isPending || (editing && record.isPending)) {
    return (
      <Shell title={title}>
        <p role="status">{t('records:detail.loading')}</p>
      </Shell>
    );
  }
  if (pet.isError || (editing && record.isError)) {
    const notFound =
      (pet.isError && recordErrorState(pet.error).kind === 'not_found') ||
      (record.isError && recordErrorState(record.error).kind === 'not_found');
    return (
      <Shell title={title}>
        <Alert tone="danger">
          {t(notFound ? 'records:detail.notFound' : 'records:detail.error')}
        </Alert>
        <div className="record-form__actions">
          {notFound ? null : (
            <Button
              variant="secondary"
              onClick={() => {
                void pet.refetch();
                void record.refetch();
              }}
            >
              {t('records:timeline.retry')}
            </Button>
          )}
          <Link to={`/app/pets/${petId}/records`}>{t('records:detail.back')}</Link>
        </div>
      </Shell>
    );
  }
  return (
    <RecordForm
      key={reloadKey}
      petId={petId}
      pet={pet.data}
      record={record.data}
      timeZone={prefs.data?.timeZone ?? browserTimeZone()}
      defaultLeadDays={prefs.data?.notify.defaultLeadDays ?? []}
      back={back}
      onReload={async () => {
        await record.refetch();
        setReloadKey((n) => n + 1);
      }}
    />
  );
}

interface RecordFormProps {
  petId: string;
  pet: PetDetail;
  record: RecordView | undefined;
  timeZone: string;
  defaultLeadDays: readonly number[];
  back: string;
  onReload: () => Promise<void>;
}

type Offers = 'future' | 'past' | null;

function RecordForm({
  petId,
  pet,
  record,
  timeZone,
  defaultLeadDays,
  back,
  onReload,
}: RecordFormProps): ReactElement {
  const t = useT();
  const issueMessage = useIssueMessage();
  const navigate = useNavigate();
  const location = useLocation();
  const editing = record !== undefined;
  const today = useMemo(() => safeToday(timeZone), [timeZone]);

  const prefill = useMemo(() => {
    const parsed = RecordPrefillSchema.safeParse(
      (location.state as { prefill?: unknown } | null)?.prefill,
    );
    return parsed.success && parsed.data.petId === petId && !editing ? parsed.data : null;
    // The router state only seeds the first render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // CL-18: the reminder of the prefill already exists, so no new recurrence or booster is proposed.
  const hideSeries = prefill?.reminderSeriesId !== undefined;

  const initial = useMemo<FormValues>(() => {
    if (record) return valuesFromRecord(record);
    return {
      ...EMPTY_VALUES,
      category: prefill?.category ?? 'vaccination',
      date: prefill?.date ?? today,
      product: prefill?.title ?? '',
      start: today,
    };
  }, [record, prefill, today]);

  const [values, setValues] = useState<FormValues>(initial);
  const [errors, setErrors] = useState<Errors>({});
  const [focusSignal, setFocusSignal] = useState(0);
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [offers, setOffers] = useState<Offers>(null);
  const [restored, setRestored] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [version, setVersion] = useState(record?.version ?? 0);
  const [conflict, setConflict] = useState<{ current: RecordView | null } | null>(null);
  const idempotency = useIdempotencyKey();
  const createRecord = useCreateRecord();
  const updateRecord = useUpdateRecord();

  const ctx = useMemo<FormContext>(() => {
    const label = (v: FormValues, code: string): string =>
      code === 'other' && v.otherLabel.trim() !== ''
        ? t('records:valence.otherNamed', { label: v.otherLabel.trim() })
        : t(`records:valence.${code}`);
    return {
      today,
      profileTimeZone: timeZone,
      defaultLeadDays,
      boosterTitle: (v) =>
        t('records:booster.titleDefault', {
          valences: v.valences.map((code) => label(v, code)).join(', '),
        }),
      reminderTitle: (v) =>
        v.type === ''
          ? t('records:category.antiparasitic')
          : t(`records:antiparasitic.type.${v.type}`),
    };
  }, [defaultLeadDays, t, timeZone, today]);

  const { clear } = useFormDraft<Partial<FormValues>>({
    key: `record-form-${petId}-${record?.recordId ?? 'new'}`,
    values: changedOnly(values, initial),
    restore: (draft) => {
      setValues((current) => ({ ...current, ...draft }));
      if (Object.keys(draft).length > 0) setRestored(true);
    },
  });

  const change = useCallback((patch: Partial<FormValues>): void => {
    setValues((current) => ({ ...current, ...patch }));
  }, []);

  // Any edit makes the next submission a new request (new Idempotency-Key).
  useEffect(() => {
    idempotency.renew();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values]);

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

  const finish = useCallback(
    (saved: RecordView): void => {
      clear();
      idempotency.renew();
      void navigate(`/app/pets/${petId}/records/${saved.recordId}`, {
        state: { recordForm: editing ? 'updated' : 'created' },
      });
    },
    [clear, editing, idempotency, navigate, petId],
  );

  const send = useCallback(
    async (versionOverride?: number): Promise<void> => {
      setServerMessage(null);
      setOffers(null);
      setConflict(null);
      const checked = record
        ? validatePatch(values, initial)
        : validateCreate(values, ctx, { hideSeries });
      if (!checked.ok) {
        showIssues(checked.issues);
        return;
      }
      const dated =
        values.category === 'vaccination' ||
        values.category === 'antiparasitic' ||
        (values.category === 'visit' && values.visitStatus === 'completed');
      if (dated && values.date > today) {
        showIssues([{ field: 'date', code: 'date_in_future' }]);
        setOffers('future');
        return;
      }
      setErrors({});
      setSubmitting(true);
      try {
        const saved = record
          ? await updateRecord.mutateAsync({
              petId,
              recordId: record.recordId,
              version: versionOverride ?? version,
              patch: checked.body as RecordPatchBody,
            })
          : await createRecord.mutateAsync({
              petId,
              body: checked.body as RecordCreateBody,
              idempotencyKey: idempotency.current(),
            });
        finish(saved);
      } catch (error) {
        const state = recordErrorState(error);
        if (state.kind === 'validation' && state.issues.length > 0) {
          const issues = state.issues.map((issue) => ({
            field: fieldOfPath(issue.path, values.category),
            code: issue.code,
          }));
          showIssues(issues);
          if (issues.some((i) => i.code === 'date_in_future')) setOffers('future');
          if (issues.some((i) => i.code === 'date_in_past')) setOffers('past');
        } else {
          if (state.kind === 'version_conflict') {
            const parsed = RecordViewSchema.safeParse(state.current);
            setConflict({ current: parsed.success ? parsed.data : null });
          } else if (state.kind === 'read_only') {
            if (state.reason === 'course_has_recorded_doses')
              setServerMessage(t('records:course.scheduleLocked'));
            else setReadOnly(true);
          } else if (state.kind === 'rate_limited') setServerMessage(t('errors:rateLimited'));
          else if (state.kind === 'unavailable') setServerMessage(t('errors:serviceUnavailable'));
          else setServerMessage(t('records:form.serverError'));
          setFocusSignal((n) => n + 1);
        }
      } finally {
        setSubmitting(false);
      }
    },
    [
      createRecord,
      ctx,
      finish,
      hideSeries,
      idempotency,
      initial,
      petId,
      record,
      showIssues,
      t,
      today,
      updateRecord,
      values,
      version,
    ],
  );

  const offline = useOfflineAwareSubmit(send);
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void offline.submit();
  };

  // R-17: T021's ConflictDialog lists the fields of my patch that differ from the current server record.
  const conflictMine = useMemo<Record<string, unknown>>(
    () => (conflict && record ? buildPatchBody(values, initial) : {}),
    [conflict, initial, record, values],
  );

  const summary: FormErrorItem[] = FIELDS.filter((field) => errors[field]).map((field) => ({
    fieldId: fieldId(field),
    message: errors[field],
  }));
  const title = t(editing ? 'records:form.titleEdit' : 'records:form.titleNew');

  if (pet.pet.status !== 'active' || readOnly) {
    return (
      <Shell title={title}>
        <Alert tone="warning">{t('records:form.readOnlyPet')}</Alert>
        <Link to={back}>{t('records:detail.back')}</Link>
      </Shell>
    );
  }

  const category = values.category;
  const section = { values, errors, change, ctx, editing };
  const hasDate =
    category === 'vaccination' || category === 'antiparasitic' || category === 'visit';
  const course = (record as { course?: { hasRecordedDoses?: boolean } } | undefined)?.course;

  return (
    <section className="record-form">
      <PageHeading>{title}</PageHeading>
      <div role="status">{restored ? <p>{t('pets:form.draftRestored')}</p> : null}</div>
      {prefill ? (
        <Alert tone="info">
          <p>{t('records:form.prefill.hint', { title: prefill.title })}</p>
          {hideSeries ? <p>{t('records:form.prefill.reminderExists')}</p> : null}
        </Alert>
      ) : null}
      <form className="record-form__form" onSubmit={onSubmit} noValidate>
        <FormErrorSummary
          title={t('errors:validation')}
          errors={summary}
          focusSignal={focusSignal}
        />
        {serverMessage ? <Alert tone="danger">{serverMessage}</Alert> : null}
        {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}
        {offers ? (
          <Alert tone="warning">
            <p>
              <strong>
                {t(
                  offers === 'future'
                    ? 'records:form.futureDate.title'
                    : 'records:form.visit.dateInPast',
                )}
              </strong>
            </p>
            {offers === 'future' ? <p>{t('records:form.futureDate.body')}</p> : null}
            <div className="record-form__actions">
              {offers === 'future' ? (
                <>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      void navigate(
                        `/app/reminders/new?petId=${encodeURIComponent(petId)}&date=${encodeURIComponent(values.date)}`,
                      );
                    }}
                  >
                    {t('records:form.futureDate.createReminder')}
                  </Button>
                  {editing ? null : (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        change({ category: 'visit', visitStatus: 'planned' });
                        setOffers(null);
                        setErrors({});
                      }}
                    >
                      {t('records:form.futureDate.planAppointment')}
                    </Button>
                  )}
                </>
              ) : (
                <Button
                  variant="secondary"
                  onClick={() => {
                    change({ visitStatus: 'completed' });
                    setOffers(null);
                    setErrors({});
                  }}
                >
                  {t('records:form.visit.recordPast')}
                </Button>
              )}
            </div>
          </Alert>
        ) : null}

        <div className="record-form__section">
          {editing ? (
            <p>
              <strong>{t(`records:category.${category}`)}</strong>
            </p>
          ) : (
            <Select
              id={fieldId('category')}
              label={t('records:form.category')}
              value={category}
              onChange={(e) => {
                change({ category: e.target.value as RecordCategoryValue });
                setErrors({});
                setOffers(null);
              }}
            >
              {HEALTH_RECORD_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {t(`records:category.${c}`)}
                </option>
              ))}
            </Select>
          )}
          {hasDate ? (
            <TextField
              id={fieldId('date')}
              type="date"
              label={t('records:form.date')}
              required
              requiredMarker="*"
              value={values.date}
              error={errors.date}
              onChange={(e) => {
                change({ date: e.target.value });
                setOffers(null);
              }}
            />
          ) : null}
        </div>

        <div className="record-form__section">
          {category === 'vaccination' ? (
            <VaccinationFields {...section} species={pet.pet.species} hideSeries={hideSeries} />
          ) : null}
          {category === 'antiparasitic' ? (
            <AntiparasiticFields {...section} species={pet.pet.species} hideSeries={hideSeries} />
          ) : null}
          {category === 'medication' ? (
            <MedicationFields
              {...section}
              scheduleLocked={course?.hasRecordedDoses === true}
              recordPath={record ? back : null}
            />
          ) : null}
          {category === 'visit' ? <VisitFields {...section} /> : null}
          {category === 'condition' ? <ConditionFields {...section} /> : null}
        </div>

        <div className="ui-field">
          <label htmlFor={fieldId('notes')} className="ui-field__label">
            {t('records:form.notes')}
          </label>
          <textarea
            id={fieldId('notes')}
            className="ui-input record-form__textarea"
            maxLength={2000}
            value={values.notes}
            aria-invalid={errors.notes ? true : undefined}
            aria-describedby={errors.notes ? `${fieldId('notes')}-error` : undefined}
            onChange={(e) => {
              change({ notes: e.target.value });
            }}
          />
          {errors.notes ? (
            <p id={`${fieldId('notes')}-error`} className="ui-field__error">
              {errors.notes}
            </p>
          ) : null}
        </div>

        <OfflineNote offline={offline.offline} />
        <div className="record-form__actions">
          <Button
            type="submit"
            loading={submitting}
            loadingLabel={t('records:form.saving')}
            aria-disabled={offline.disabled || undefined}
          >
            {t('records:form.submit')}
          </Button>
          <Link to={back}>{t('records:form.cancel')}</Link>
        </div>
      </form>
      <ConflictDialog
        open={conflict !== null}
        mine={conflictMine}
        current={(conflict?.current as unknown as Record<string, unknown> | null) ?? {}}
        busy={submitting}
        onReload={() => {
          clear();
          setConflict(null);
          void onReload();
        }}
        onOverwrite={() => {
          const current = conflict?.current;
          if (!current) {
            // The server did not send a readable current record: fall back to reloading it.
            clear();
            setConflict(null);
            void onReload();
            return;
          }
          setVersion(current.version);
          void send(current.version);
        }}
      />
    </section>
  );
}

export default RecordFormPage;
