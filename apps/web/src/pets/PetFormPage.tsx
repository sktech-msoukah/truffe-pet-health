// Pet form, create and edit [US-020] [US-021] [FR-040] [FR-048] to [FR-052] [FR-056] [FR-057] [FR-058] [NFR-022].
// Validation uses the shared Zod schemas (same rules as the server); the draft goes through `useFormDraft`
// (never the photo file); one `Idempotency-Key` per create submission; `If-Match` from the cached versions.
import {
  SPECIES,
  SPECIES_CAPABILITIES,
  SERVICE_PUBLIC_DOG_CATEGORY_URL,
  isFrenchCategoryApplicable,
  todayInZone,
  type Species,
} from '@truffe-pet-health/shared';
import { type PetDetail } from '@truffe-pet-health/shared/api/pets';
import { useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { PageHeading } from '../app/PageHeading.tsx';
import { usePreferences } from '../api/account.ts';
import {
  petErrorState,
  petKeys,
  uploadPetPhoto,
  useCheckIdentification,
  useCreatePet,
  useDeleteIdentification,
  useDeletePassport,
  useDeletePhoto,
  useIdempotencyKey,
  usePet,
  usePutIdentification,
  usePutPassport,
  useUpdatePet,
  type PhotoUploadOutcome,
} from '../api/pets.ts';
import {
  Alert,
  Button,
  FormErrorSummary,
  SegmentedControl,
  Select,
  TextField,
  type FormErrorItem,
} from '../components/ui/index.ts';
import { useFormDraft } from '../forms/useFormDraft.ts';
import { useOfflineAwareSubmit } from '../forms/useOfflineAwareSubmit.ts';
import {
  IdentificationFields,
  type IdentificationWarnings,
} from './components/IdentificationFields.tsx';
import { PassportFields } from './components/PassportFields.tsx';
import { PhotoField, type PickedPhoto } from './components/PhotoField.tsx';
import {
  EMPTY_VALUES,
  FIELD_IDS,
  valuesFromDetail,
  validateForm,
  type FormValues,
} from './components/pet-form-model.ts';
import './PetFormPage.css';

type Translate = (key: string, options?: Record<string, unknown>) => string;

const NO_WARNINGS: IdentificationWarnings = {
  checking: false,
  failed: false,
  notIso: false,
  duplicates: [],
};

const PHOTO_REASON_KEY: Record<string, string> = {
  too_large: 'photo.tooLarge',
  unsupported_type: 'photo.unsupported',
  unsupported: 'photo.unsupported',
  infected: 'photo.infected',
  scan_error: 'photo.scanError',
  superseded: 'photo.superseded',
  pet_not_active: 'photo.petNotActive',
};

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
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(values) as (keyof FormValues)[]) {
    if (values[key] !== initial[key]) out[key] = values[key];
  }
  return out;
}

export function PetFormPage(): ReactElement {
  const { petId } = useParams();
  return petId ? <EditPetForm petId={petId} /> : <PetFormLoader detail={undefined} />;
}

function EditPetForm({ petId }: { petId: string }): ReactElement {
  const { t } = useTranslation('pets');
  const query = usePet(petId);
  const [reloadKey, setReloadKey] = useState(0);
  if (query.isPending) {
    return (
      <section className="pets-form">
        <PageHeading>{t('list.title')}</PageHeading>
        <p role="status">{t('form.loading')}</p>
      </section>
    );
  }
  if (query.isError) {
    const notFound = petErrorState(query.error).kind === 'not_found';
    return (
      <section className="pets-form">
        <PageHeading>{t('list.title')}</PageHeading>
        <Alert tone="danger">{notFound ? t('profile.notFound') : t('profile.error')}</Alert>
        <div className="pets-form__actions">
          {notFound ? null : (
            <Button
              variant="secondary"
              onClick={() => {
                void query.refetch();
              }}
            >
              {t('list.retry')}
            </Button>
          )}
          <Link to="/app/pets">{t('profile.backToList')}</Link>
        </div>
      </section>
    );
  }
  return (
    <PetFormLoader
      key={reloadKey}
      detail={query.data}
      onReload={async () => {
        await query.refetch();
        setReloadKey((n) => n + 1);
      }}
    />
  );
}

/** Waits for the account preferences (home country, time zone) so the French category never pops in late. */
function PetFormLoader({
  detail,
  onReload,
}: {
  detail: PetDetail | undefined;
  onReload?: () => Promise<void>;
}): ReactElement {
  const { t } = useTranslation('pets');
  const prefs = usePreferences();
  if (prefs.isPending) {
    return (
      <section className="pets-form">
        <PageHeading>
          {detail ? t('form.editTitle', { name: detail.pet.name }) : t('form.createTitle')}
        </PageHeading>
        <p role="status">{t('form.loading')}</p>
      </section>
    );
  }
  return (
    <PetForm
      detail={detail}
      homeCountry={prefs.data?.homeCountry}
      timeZone={prefs.data?.timeZone ?? browserTimeZone()}
      onReload={onReload}
    />
  );
}

interface PetFormProps {
  detail: PetDetail | undefined;
  homeCountry: string | undefined;
  timeZone: string;
  onReload: (() => Promise<void>) | undefined;
}

function PetForm({ detail, homeCountry, timeZone, onReload }: PetFormProps): ReactElement {
  const { t: translate } = useTranslation('pets');
  const t = translate as unknown as Translate;
  const { t: tErrors } = useTranslation('errors');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const mode = detail ? 'edit' : 'create';
  const petId = detail?.pet.petId ?? '';

  const initial = useMemo(() => (detail ? valuesFromDetail(detail) : EMPTY_VALUES), [detail]);
  const [values, setValues] = useState<FormValues>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [focusSignal, setFocusSignal] = useState(0);
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [limitMax, setLimitMax] = useState<number | null>(null);
  const [restored, setRestored] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [warnings, setWarnings] = useState<IdentificationWarnings>(NO_WARNINGS);
  const [photo, setPhoto] = useState<PickedPhoto | null>(null);
  const [photoProblem, setPhotoProblem] = useState<{ message: string; petId: string } | null>(null);
  const shownKey = useRef<string | null>(null);
  const done = useRef({ profile: false, identification: false, passport: false });
  const versions = useRef({
    pet: detail?.pet.version ?? 0,
    identification: detail?.identification?.version,
    passport: detail?.passport?.version,
  });
  const createdId = useRef<string | null>(null);
  const idempotency = useIdempotencyKey();

  const createPet = useCreatePet();
  const updatePet = useUpdatePet(petId);
  const putIdentification = usePutIdentification(petId);
  const deleteIdentification = useDeleteIdentification(petId);
  const putPassport = usePutPassport(petId);
  const deletePassport = useDeletePassport(petId);
  const deletePhoto = useDeletePhoto(petId);
  const check = useCheckIdentification();

  const species = (SPECIES as readonly string[]).includes(values.species)
    ? (values.species as Species)
    : undefined;
  const frenchCategoryApplicable = species
    ? detail?.pet.species === species
      ? detail.derived.frenchCategoryApplicable
      : isFrenchCategoryApplicable(species, homeCountry)
    : false;
  const today = useMemo(() => safeToday(timeZone), [timeZone]);

  const { clear } = useFormDraft<Partial<FormValues>>({
    key: detail ? `pet-form-${petId}` : 'pet-form-new',
    values: changedOnly(values, initial),
    restore: (draft) => {
      setValues((current) => ({ ...current, ...draft }));
      if (Object.keys(draft).length > 0) setRestored(true);
    },
  });

  const change = useCallback((patch: Partial<FormValues>): void => {
    setValues((current) => ({ ...current, ...patch }));
  }, []);

  // Any edit makes the next submission a new request (new Idempotency-Key, steps run again).
  useEffect(() => {
    idempotency.renew();
    done.current = { profile: false, identification: false, passport: false };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values]);

  const runCheck = useCallback(async (): Promise<IdentificationWarnings> => {
    const number = values.idNumber.trim();
    if (values.idType === '' || number === '') return NO_WARNINGS;
    const key = `${values.idType}|${number}`;
    setWarnings({ ...NO_WARNINGS, checking: true });
    try {
      const result = await check.mutateAsync({
        type: values.idType as 'microchip' | 'tattoo',
        number,
        ...(detail ? { excludePetId: petId } : {}),
      });
      const next: IdentificationWarnings = {
        checking: false,
        failed: false,
        notIso: values.idType === 'microchip' && !result.isoCompliant,
        duplicates: result.duplicates.map((pet) => pet.name),
      };
      shownKey.current = key;
      setWarnings(next);
      return next;
    } catch {
      const next = { ...NO_WARNINGS, failed: true };
      shownKey.current = key;
      setWarnings(next);
      return next;
    }
  }, [check, detail, petId, values.idNumber, values.idType]);

  const finish = useCallback(
    (id: string): void => {
      clear();
      void queryClient.invalidateQueries({ queryKey: petKeys.all });
      void navigate(`/app/pets/${encodeURIComponent(id)}`, {
        state: { petForm: mode === 'create' ? 'created' : 'saved' },
      });
    },
    [clear, mode, navigate, queryClient],
  );

  const uploadPhoto = useCallback(
    async (id: string, picked: PickedPhoto): Promise<boolean> => {
      let outcome: PhotoUploadOutcome;
      try {
        outcome = await uploadPetPhoto(id, picked.file, picked.crop);
      } catch {
        setPhotoProblem({ message: t('photo.failed'), petId: id });
        return false;
      }
      if (outcome.outcome === 'rejected') {
        setPhotoProblem({
          message: t(PHOTO_REASON_KEY[outcome.reason] ?? 'photo.failed'),
          petId: id,
        });
        return false;
      }
      return true;
    },
    [t],
  );

  const send = useCallback(async (): Promise<void> => {
    setServerMessage(null);
    setConflict(false);
    setLimitMax(null);
    // A pet created by a previous attempt only needs its photo again.
    if (createdId.current && !photo) {
      finish(createdId.current);
      return;
    }
    if (createdId.current && photo) {
      setSubmitting(true);
      setPhotoProblem(null);
      const ok = await uploadPhoto(createdId.current, photo);
      setSubmitting(false);
      if (ok) finish(createdId.current);
      return;
    }
    const result = validateForm(values, { mode, frenchCategoryApplicable, today });
    if (!result.ok) {
      const next: Record<string, string> = {};
      for (const issue of result.issues) next[issue.field] = t(issue.key, issue.params);
      setErrors(next);
      setFocusSignal((n) => n + 1);
      return;
    }
    setErrors({});
    const { built } = result;
    setSubmitting(true);
    try {
      // Live identification check: warn first, then let the user correct or continue.
      if (built.identification) {
        const key = `${built.identification.type}|${built.identification.number.trim()}`;
        if (shownKey.current !== key) {
          const found = await runCheck();
          if (found.notIso || found.duplicates.length > 0) {
            document.getElementById(FIELD_IDS.idNumber)?.focus();
            return;
          }
        }
      }
      let id = petId;
      if (mode === 'create') {
        const created = await createPet.mutateAsync({
          body: built.profile,
          idempotencyKey: idempotency.current(),
        });
        id = created.pet.petId;
        createdId.current = id;
      } else {
        if (!done.current.profile) {
          const saved = await updatePet.mutateAsync({
            version: versions.current.pet,
            update: built.update,
          });
          versions.current.pet = saved.pet.version;
          done.current.profile = true;
        }
        if (!done.current.identification) {
          if (built.identification) {
            const saved = await putIdentification.mutateAsync({
              ...(versions.current.identification === undefined
                ? {}
                : { version: versions.current.identification }),
              identification: built.identification,
            });
            versions.current.identification = saved.identification.version;
          } else if (versions.current.identification !== undefined) {
            await deleteIdentification.mutateAsync({ version: versions.current.identification });
            versions.current.identification = undefined;
          }
          done.current.identification = true;
        }
        if (!done.current.passport) {
          if (built.passport) {
            const saved = await putPassport.mutateAsync({
              ...(versions.current.passport === undefined
                ? {}
                : { version: versions.current.passport }),
              passport: built.passport,
            });
            versions.current.passport = saved.passport.version;
          } else if (versions.current.passport !== undefined) {
            await deletePassport.mutateAsync({ version: versions.current.passport });
            versions.current.passport = undefined;
          }
          done.current.passport = true;
        }
      }
      if (photo) {
        const ok = await uploadPhoto(id, photo);
        if (!ok) return;
      }
      idempotency.renew();
      finish(id);
    } catch (error) {
      const state = petErrorState(error);
      if (state.kind === 'version_conflict') setConflict(true);
      else if (state.kind === 'read_only') setReadOnly(true);
      else if (state.kind === 'limit_reached') setLimitMax(state.max ?? 0);
      else if (state.kind === 'rate_limited') setServerMessage(tErrors('rateLimited'));
      else {
        setServerMessage(t('form.saveFailed'));
      }
      setFocusSignal((n) => n + 1);
    } finally {
      setSubmitting(false);
    }
  }, [
    createPet,
    deleteIdentification,
    deletePassport,
    finish,
    frenchCategoryApplicable,
    idempotency,
    mode,
    petId,
    photo,
    putIdentification,
    putPassport,
    runCheck,
    t,
    tErrors,
    today,
    updatePet,
    uploadPhoto,
    values,
  ]);

  const offline = useOfflineAwareSubmit(send);

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void offline.submit();
  };

  const summary: FormErrorItem[] = (Object.keys(FIELD_IDS) as (keyof typeof FIELD_IDS)[])
    .filter((field) => errors[field])
    .map((field) => ({ fieldId: FIELD_IDS[field], message: errors[field] }));

  const title = detail ? t('form.editTitle', { name: detail.pet.name }) : t('form.createTitle');

  if (readOnly || detail?.derived.readOnly) {
    return (
      <section className="pets-form">
        <PageHeading>{title}</PageHeading>
        <Alert tone="warning" title={t('form.readOnly.title')}>
          {t('form.readOnly.body', { name: detail?.pet.name ?? '' })}
        </Alert>
        <Link to={detail ? `/app/pets/${encodeURIComponent(petId)}` : '/app/pets'}>
          {t('profile.backToList')}
        </Link>
      </section>
    );
  }

  const birthOptions = [
    { value: 'exact', label: t('form.fields.birthDateExact') },
    { value: 'approximate', label: t('form.fields.birthDateApproximate') },
  ];

  return (
    <section className="pets-form">
      <PageHeading>{title}</PageHeading>
      <p>{t('form.requiredNote')}</p>
      <div role="status">{restored ? <p>{t('form.draftRestored')}</p> : null}</div>
      <form className="pets-form__form" onSubmit={onSubmit} noValidate>
        <FormErrorSummary
          title={tErrors('validation')}
          errors={summary}
          focusSignal={focusSignal}
        />
        {conflict ? (
          <Alert tone="danger" title={t('form.conflict.title')}>
            <p>{t('form.conflict.body')}</p>
            {onReload ? (
              <Button
                variant="secondary"
                onClick={() => {
                  void onReload();
                }}
              >
                {t('form.conflict.reload')}
              </Button>
            ) : null}
          </Alert>
        ) : null}
        {limitMax !== null ? (
          <Alert tone="danger" title={t('limit.title')}>
            <p>{t('limit.body', { max: limitMax })}</p>
            <Link to="/app/pets">{t('limit.goToList')}</Link>
          </Alert>
        ) : null}
        {serverMessage ? <Alert tone="danger">{serverMessage}</Alert> : null}
        {photoProblem ? (
          <Alert tone="warning">
            <p>{photoProblem.message}</p>
            <Link to={`/app/pets/${encodeURIComponent(photoProblem.petId)}`}>
              {t('profile.title', { name: values.name })}
            </Link>
          </Alert>
        ) : null}
        {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}

        <fieldset className="pets-form__section">
          <legend className="pets-form__legend">{t('form.sections.identity')}</legend>
          <TextField
            id={FIELD_IDS.name}
            label={t('form.fields.name')}
            hint={t('form.fields.nameHint')}
            required
            requiredMarker="*"
            autoComplete="off"
            maxLength={60}
            value={values.name}
            error={errors.name}
            onChange={(e) => {
              change({ name: e.target.value });
            }}
          />
          <Select
            id={FIELD_IDS.species}
            label={t('form.fields.species')}
            required
            requiredMarker="*"
            value={values.species}
            error={errors.species}
            onChange={(e) => {
              change({ species: e.target.value });
            }}
          >
            <option value="">{t('form.options.choose')}</option>
            {SPECIES.map((code) => (
              <option key={code} value={code}>
                {t(`species.${code}`)}
              </option>
            ))}
          </Select>
          <Select
            id={FIELD_IDS.sex}
            label={t('form.fields.sex')}
            value={values.sex}
            onChange={(e) => {
              change({ sex: e.target.value });
            }}
          >
            <option value="">{t('sex.unknown')}</option>
            <option value="male">{t('sex.male')}</option>
            <option value="female">{t('sex.female')}</option>
          </Select>
          <Select
            id={FIELD_IDS.neutered}
            label={t('form.fields.neutered')}
            value={values.neutered}
            onChange={(e) => {
              change({ neutered: e.target.value });
            }}
          >
            <option value="">{t('neutered.unknown')}</option>
            <option value="yes">{t('neutered.yes')}</option>
            <option value="no">{t('neutered.no')}</option>
          </Select>
          <SegmentedControl
            legend={t('form.fields.birthDateMode')}
            options={birthOptions}
            value={values.approximate ? 'approximate' : 'exact'}
            onChange={(next) => {
              change({ approximate: next === 'approximate' });
            }}
          />
          {values.approximate ? (
            <TextField
              id={FIELD_IDS.birthDate}
              type="month"
              label={t('form.fields.birthMonth')}
              hint={t('form.fields.birthDateApproximateHint')}
              value={values.birthMonth}
              error={errors.birthDate}
              onChange={(e) => {
                change({ birthMonth: e.target.value });
              }}
            />
          ) : (
            <TextField
              id={FIELD_IDS.birthDate}
              type="date"
              label={t('form.fields.birthDate')}
              value={values.birthDate}
              error={errors.birthDate}
              onChange={(e) => {
                change({ birthDate: e.target.value });
              }}
            />
          )}
          <TextField
            id={FIELD_IDS.breed}
            label={t('form.fields.breed')}
            autoComplete="off"
            maxLength={80}
            value={values.breed}
            error={errors.breed}
            onChange={(e) => {
              change({ breed: e.target.value });
            }}
          />
          <TextField
            id={FIELD_IDS.colour}
            label={t('form.fields.colour')}
            autoComplete="off"
            maxLength={120}
            value={values.colour}
            error={errors.colour}
            onChange={(e) => {
              change({ colour: e.target.value });
            }}
          />
          {species && SPECIES_CAPABILITIES[species].frenchCategory && frenchCategoryApplicable ? (
            <>
              <Select
                id={FIELD_IDS.frenchCategory}
                label={t('frenchCategory.label')}
                hint={t('frenchCategory.hint')}
                value={values.frenchCategory}
                error={errors.frenchCategory}
                onChange={(e) => {
                  change({ frenchCategory: e.target.value });
                }}
              >
                <option value="">{t('form.options.choose')}</option>
                <option value="none">{t('frenchCategory.none')}</option>
                <option value="cat1">{t('frenchCategory.category1')}</option>
                <option value="cat2">{t('frenchCategory.category2')}</option>
              </Select>
              <p>
                <a href={SERVICE_PUBLIC_DOG_CATEGORY_URL} target="_blank" rel="noopener noreferrer">
                  {t('frenchCategory.linkText')} {t('frenchCategory.linkNewTab')}
                </a>
              </p>
            </>
          ) : null}
        </fieldset>

        <PhotoField
          petName={values.name}
          species={values.species}
          currentUrl={detail?.photo?.thumbUrl}
          onChange={setPhoto}
          {...(detail?.photo
            ? {
                onRemoveCurrent: () => {
                  deletePhoto.mutate();
                },
              }
            : {})}
        />

        <IdentificationFields
          values={values}
          errors={errors}
          onChange={change}
          onNumberBlur={() => {
            void runCheck();
          }}
          warnings={warnings}
        />

        <PassportFields values={values} errors={errors} onChange={change} />

        <fieldset className="pets-form__section">
          <legend className="pets-form__legend">{t('form.sections.notes')}</legend>
          <div className={['ui-field', errors.notes ? 'ui-field--error' : ''].join(' ').trim()}>
            <label htmlFor={FIELD_IDS.notes} className="ui-field__label">
              {t('form.fields.notes')}
            </label>
            <p id={`${FIELD_IDS.notes}-hint`} className="ui-field__hint">
              {t('form.fields.notesHint')}
            </p>
            <textarea
              id={FIELD_IDS.notes}
              className="ui-input pets-form__textarea"
              maxLength={2000}
              value={values.notes}
              aria-invalid={errors.notes ? true : undefined}
              aria-describedby={`${FIELD_IDS.notes}-hint`}
              onChange={(e) => {
                change({ notes: e.target.value });
              }}
            />
            {errors.notes ? <p className="ui-field__error">{errors.notes}</p> : null}
          </div>
        </fieldset>

        <div className="pets-form__actions">
          <Button
            type="submit"
            loading={submitting}
            loadingLabel={t('form.saving')}
            aria-disabled={offline.disabled || undefined}
          >
            {t('form.save')}
          </Button>
          <Link to={detail ? `/app/pets/${encodeURIComponent(petId)}` : '/app/pets'}>
            {t('form.cancel')}
          </Link>
        </div>
      </form>
    </section>
  );
}

export default PetFormPage;
