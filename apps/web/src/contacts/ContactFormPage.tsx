// Contact form, create and edit [US-058] [FR-174] [NFR-022] (CL-14, CL-15): clinic and vet names, phone, email,
// website, address, notes, emergency switch and "Primary vet for" (active pets). Validation with the shared Zod
// schemas, server issues mapped to fields, draft kept in the session, `If-Match` on edit with the 409 conflict dialog.
import {
  ContactViewSchema,
  type ContactView as SharedContactView,
} from '@truffe-pet-health/shared/api/contacts';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import {
  contactErrorState,
  useContact,
  useCreateContact,
  useIdempotencyKey,
  useUpdateContact,
  type ContactCreateBody,
} from '../api/contacts.ts';
import { ApiClientError } from '../api/client.ts';
import { useActivePets } from '../api/pets.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  Alert,
  Button,
  Checkbox,
  FormErrorSummary,
  Switch,
  TextField,
  type FormErrorItem,
} from '../components/ui/index.ts';
import { useFormDraft } from '../forms/useFormDraft.ts';
import { useOfflineAwareSubmit } from '../forms/useOfflineAwareSubmit.ts';
import { OfflineNote } from '../pets/components/OfflineNote.tsx';
import { ConflictDialog } from '../records/components/ConflictDialog.tsx';
import {
  EMPTY_VALUES,
  TEXT_FIELDS,
  buildPatchBody,
  fieldId,
  fieldOfPath,
  validateCreate,
  validatePatch,
  valuesFromContact,
  type FieldIssue,
  type FieldKey,
  type FormValues,
} from './components/contact-form-model.ts';
import { useContactIssueMessage } from './components/useContactIssueMessage.ts';
import '../styles/contacts.css';

type Errors = Partial<Record<FieldKey, string>>;

function changedOnly(values: FormValues, initial: FormValues): Partial<FormValues> {
  const out: Partial<FormValues> = {};
  for (const key of Object.keys(values) as (keyof FormValues)[]) {
    if (JSON.stringify(values[key]) !== JSON.stringify(initial[key]))
      Object.assign(out, { [key]: values[key] });
  }
  return out;
}

export function ContactFormPage(): ReactElement {
  const { contactId } = useParams();
  return <Loader contactId={contactId} />;
}

function Shell({ title, children }: { title: string; children: React.ReactNode }): ReactElement {
  return (
    <section className="page contacts-page">
      <PageHeading>{title}</PageHeading>
      {children}
    </section>
  );
}

function Loader({ contactId }: { contactId: string | undefined }): ReactElement {
  const { t } = useTranslation('contacts');
  const editing = contactId !== undefined;
  const title = t(editing ? 'form.editTitle' : 'form.addTitle');
  const contact = useContact(contactId);
  const pets = useActivePets();
  const [reloadKey, setReloadKey] = useState(0);
  const back = contactId ? `/app/contacts/${encodeURIComponent(contactId)}` : '/app/contacts';

  if (pets.isPending || (editing && contact.isPending)) {
    return (
      <Shell title={title}>
        <p role="status">{t('loading')}</p>
      </Shell>
    );
  }
  if (pets.isError || (editing && contact.isError)) {
    const notFound =
      editing && contact.isError && contactErrorState(contact.error).kind === 'not_found';
    return (
      <Shell title={title}>
        <Alert tone="danger">{t(notFound ? 'notFound' : 'error')}</Alert>
        <div className="page-actions">
          {notFound ? null : (
            <Button
              variant="secondary"
              onClick={() => {
                void pets.refetch();
                void contact.refetch();
              }}
            >
              {t('retry')}
            </Button>
          )}
          <Link to="/app/contacts">{t('back')}</Link>
        </div>
      </Shell>
    );
  }
  return (
    <ContactForm
      key={reloadKey}
      title={title}
      contact={contact.data}
      latest={contact.data}
      pets={pets.data.items.filter((p) => p.status === 'active')}
      back={back}
      onReload={async () => {
        await contact.refetch();
        setReloadKey((n) => n + 1);
      }}
    />
  );
}

interface ContactFormProps {
  title: string;
  contact: SharedContactView | undefined;
  /** Latest server copy (refetched after a 409): source of the version for "Overwrite". */
  latest: SharedContactView | undefined;
  pets: readonly { petId: string; name: string }[];
  back: string;
  onReload: () => Promise<void>;
}

function ContactForm({
  title,
  contact: loaded,
  latest,
  pets,
  back,
  onReload,
}: ContactFormProps): ReactElement {
  const { t } = useTranslation(['contacts', 'errors', 'pets']);
  const issueMessage = useContactIssueMessage();
  const navigate = useNavigate();
  // The copy loaded at mount: a refetch after a 409 must not change what "my changes" are measured against.
  const [contact] = useState(loaded);
  const editing = contact !== undefined;
  const initial = useMemo<FormValues>(
    () => (contact ? valuesFromContact(contact) : EMPTY_VALUES),
    [contact],
  );
  const [values, setValues] = useState<FormValues>(initial);
  const [errors, setErrors] = useState<Errors>({});
  const [focusSignal, setFocusSignal] = useState(0);
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [conflict, setConflict] = useState<{ current: SharedContactView | null } | null>(null);
  const idempotency = useIdempotencyKey();
  const createContact = useCreateContact();
  const updateContact = useUpdateContact();

  const { clear } = useFormDraft<Partial<FormValues>>({
    key: `contact-form-${contact?.contactId ?? 'new'}`,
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

  const send = useCallback(
    async (versionOverride?: number): Promise<void> => {
      setServerMessage(null);
      setConflict(null);
      const checked = contact ? validatePatch(values, initial) : validateCreate(values);
      if (!checked.ok) {
        showIssues(checked.issues);
        return;
      }
      setErrors({});
      setSubmitting(true);
      try {
        const saved = contact
          ? await updateContact.mutateAsync({
              contactId: contact.contactId,
              version: versionOverride ?? contact.version,
              patch: checked.body,
            })
          : await createContact.mutateAsync({
              body: checked.body as ContactCreateBody,
              idempotencyKey: idempotency.current(),
            });
        clear();
        idempotency.renew();
        void navigate(`/app/contacts/${encodeURIComponent(saved.contactId)}`, {
          state: { contactForm: editing ? 'saved' : 'created' },
        });
      } catch (error) {
        const state = contactErrorState(error);
        if (state.kind === 'validation' && state.issues.length > 0) {
          showIssues(state.issues.map((i) => ({ field: fieldOfPath(i.path), code: i.code })));
        } else if (state.kind === 'version_conflict') {
          const parsed = ContactViewSchema.safeParse(state.current);
          setConflict({ current: parsed.success ? parsed.data : null });
        } else {
          if (error instanceof ApiClientError && error.code === 'LIMIT_REACHED') {
            const max = typeof error.details?.max === 'number' ? error.details.max : 100;
            setServerMessage(t('contacts:limit.reached', { max }));
          } else if (state.kind === 'rate_limited') setServerMessage(t('errors:rateLimited'));
          else if (state.kind === 'unavailable') setServerMessage(t('errors:serviceUnavailable'));
          else setServerMessage(t('contacts:form.failed'));
          setFocusSignal((n) => n + 1);
        }
      } finally {
        setSubmitting(false);
      }
    },
    [
      clear,
      contact,
      createContact,
      editing,
      idempotency,
      initial,
      navigate,
      showIssues,
      t,
      updateContact,
      values,
    ],
  );

  const offline = useOfflineAwareSubmit(send);
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void offline.submit();
  };

  const conflictMine = useMemo<Record<string, unknown>>(
    () => (conflict && contact ? buildPatchBody(values, initial) : {}),
    [conflict, contact, initial, values],
  );
  const conflictCurrent = conflict?.current ?? latest;

  const label = (field: string): string =>
    (t as unknown as (k: string) => string)(`contacts:field.${field}`);
  const summary: FormErrorItem[] = ([...TEXT_FIELDS, 'emergency', 'primaryForPetIds'] as FieldKey[])
    .filter((f) => errors[f])
    .map((f) => ({ fieldId: fieldId(f), message: errors[f] }));

  const text = (
    field: (typeof TEXT_FIELDS)[number],
    extra: Partial<React.ComponentProps<typeof TextField>> = {},
  ): ReactElement => (
    <TextField
      id={fieldId(field)}
      label={label(field)}
      value={values[field]}
      error={errors[field]}
      onChange={(e) => {
        change({ [field]: e.target.value });
      }}
      {...extra}
    />
  );
  const area = (field: 'address' | 'notes'): ReactElement => {
    const errorId = errors[field] ? `${fieldId(field)}-error` : undefined;
    return (
      <div className={`ui-field${errors[field] ? ' ui-field--error' : ''}`}>
        <label htmlFor={fieldId(field)} className="ui-field__label">
          {label(field)}
        </label>
        <textarea
          id={fieldId(field)}
          className="ui-input contacts-form__textarea"
          rows={3}
          value={values[field]}
          aria-invalid={errors[field] ? true : undefined}
          aria-describedby={errorId}
          onChange={(e) => {
            change({ [field]: e.target.value });
          }}
        />
        {errors[field] ? (
          <p id={errorId} className="ui-field__error">
            {errors[field]}
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <section className="page contacts-page">
      <PageHeading>{title}</PageHeading>
      <div role="status">{restored ? <p>{t('pets:form.draftRestored')}</p> : null}</div>
      <form className="contacts-form" onSubmit={onSubmit} noValidate>
        <FormErrorSummary
          title={t('errors:validation')}
          errors={summary}
          focusSignal={focusSignal}
        />
        {serverMessage ? <Alert tone="danger">{serverMessage}</Alert> : null}
        {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}
        {text('clinicName', { autoComplete: 'organization' })}
        {text('vetName')}
        {text('phone', { type: 'tel', autoComplete: 'tel', hint: t('contacts:form.phoneHint') })}
        {text('email', { type: 'email', autoComplete: 'email' })}
        {text('website', { type: 'url' })}
        {area('address')}
        {area('notes')}
        <Switch
          id={fieldId('emergency')}
          label={label('emergency')}
          hint={t('contacts:form.emergencyHint')}
          checked={values.emergency}
          onCheckedChange={(checked) => {
            change({ emergency: checked });
          }}
        />
        <fieldset className="contacts-form__pets">
          <legend>{t('contacts:form.primaryPets')}</legend>
          {pets.length === 0 ? (
            <p>{t('contacts:form.noPets')}</p>
          ) : (
            pets.map((pet) => (
              <Checkbox
                key={pet.petId}
                label={pet.name}
                checked={values.primaryForPetIds.includes(pet.petId)}
                onChange={(e) => {
                  change({
                    primaryForPetIds: e.target.checked
                      ? [...values.primaryForPetIds, pet.petId]
                      : values.primaryForPetIds.filter((id) => id !== pet.petId),
                  });
                }}
              />
            ))
          )}
        </fieldset>
        <OfflineNote offline={offline.offline} />
        <div className="page-actions">
          <Button
            type="submit"
            disabled={offline.disabled}
            loading={submitting}
            loadingLabel={t('contacts:form.saving')}
          >
            {t('contacts:form.save')}
          </Button>
          <Link to={back} className="button button--secondary">
            {t('contacts:form.cancel')}
          </Link>
        </div>
      </form>
      <ConflictDialog
        open={conflict !== null}
        mine={conflictMine}
        current={conflictCurrent ?? {}}
        busy={submitting}
        fieldLabel={label}
        onReload={() => {
          clear();
          setConflict(null);
          void onReload();
        }}
        onOverwrite={() => {
          void send(conflictCurrent?.version);
        }}
      />
    </section>
  );
}
