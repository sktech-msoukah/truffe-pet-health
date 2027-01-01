// Pet profile of 003 [US-021] [US-022] [FR-050] [FR-053] [FR-054] [FR-055] [FR-056] [NFR-022]: sections,
// status actions, photo management, typed-name deletion, read-only state for archived pets.
import { SERVICE_PUBLIC_DOG_CATEGORY_URL, type Crop } from '@truffe-pet-health/shared';
import { type PetDetail, type PetVisibleStatus } from '@truffe-pet-health/shared/api/pets';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { type TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useUserFormat, type UserFormat } from '../account/useUserFormat.ts';
import {
  petErrorState,
  useChangePetStatus,
  useCropPhoto,
  useDeletePhoto,
  usePet,
  useUploadPetPhoto,
} from '../api/pets.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  Alert,
  Button,
  DescriptionList,
  Dialog,
  FilePicker,
  ImageCropper,
  PetAvatar,
  UserText,
  type DescriptionItem,
} from '../components/ui/index.ts';
import { ImportEntry } from '../features/imports/ImportEntry.tsx';
import { useOfflineAwareSubmit } from '../forms/useOfflineAwareSubmit.ts';
import { ActiveConditions } from './components/ActiveConditions.tsx';
import { ActiveCourses } from './components/ActiveCourses.tsx';
import { DeletePetDialog } from './components/DeletePetDialog.tsx';
import { LatestRecords } from './components/LatestRecords.tsx';
import { OfflineNote } from './components/OfflineNote.tsx';
import { PetDocuments } from './components/PetDocuments.tsx';
import { PrimaryVetCard } from './components/PrimaryVetCard.tsx';
import { summaryPath } from '../reports/routes.ts';
import { useReportsI18nReady } from '../reports/i18n.ts';
import { RabiesPanel } from '../rules/RabiesPanel.tsx';
import { VaccinationStatus } from './components/VaccinationStatus.tsx';
import '../styles/pets.css';

type TFn = TFunction<'pets'>;

function birthText(pet: PetDetail['pet'], t: TFn, format: UserFormat): string {
  const birth = pet.birthDate;
  if (!birth) return t('profile.birthDateUnknown');
  if ('date' in birth) return t('profile.birthDate', { date: format.formatDate(birth.date) });
  const month = new Intl.DateTimeFormat(format.lang, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${birth.month}-01T00:00:00Z`));
  return t('profile.birthDateApproximate', { date: month });
}

function IdentificationSection({
  detail,
  t,
  format,
}: {
  detail: PetDetail;
  t: TFn;
  format: UserFormat;
}): ReactElement {
  const { identification } = detail;
  const status = detail.derived.identification;
  return (
    <section aria-labelledby="pet-identification" className="pets-section">
      <h2 id="pet-identification">{t('profile.sections.identification')}</h2>
      {identification ? (
        <>
          <p>
            {t('identification.summary', {
              type: t(`identification.${identification.type}`),
              number: identification.number,
            })}
          </p>
          {identification.date ? (
            <p>
              {t('identification.date')}: {format.formatDate(identification.date)}
            </p>
          ) : null}
          {status && !status.isoCompliant && identification.type === 'microchip' ? (
            <Alert tone="warning">{t('identification.warnings.notIso')}</Alert>
          ) : null}
          {status?.tattooEu ? (
            <Alert tone={status.tattooEu === 'not_accepted' ? 'warning' : 'info'}>
              {t(TATTOO_KEYS[status.tattooEu])}
            </Alert>
          ) : null}
        </>
      ) : (
        <p>{t('identification.none')}</p>
      )}
    </section>
  );
}

function PassportSection({
  detail,
  t,
  format,
}: {
  detail: PetDetail;
  t: TFn;
  format: UserFormat;
}): ReactElement {
  const { passport } = detail;
  const status = detail.derived.passport;
  return (
    <section aria-labelledby="pet-passport" className="pets-section">
      <h2 id="pet-passport">{t('profile.sections.passport')}</h2>
      {passport ? (
        <>
          <p>
            {t('passport.number')}: <UserText>{passport.number}</UserText>
          </p>
          {status ? (
            <>
              <p>
                {t('passport.model')}: {t(`passport.models.${status.model}`)}
              </p>
              <p>
                {t('passport.status.label')}:{' '}
                {status.acceptance === 'accepted'
                  ? t('passport.status.accepted')
                  : status.acceptance === 'accepted_transitional'
                    ? t('passport.status.acceptedTransitional', {
                        date: status.until ? format.formatDate(status.until) : '',
                      })
                    : status.acceptance === 'transition_ended'
                      ? t('passport.status.transitionEnded')
                      : t('passport.status.undetermined')}
              </p>
              {status.provisional ? <p>{t('passport.ruleNote')}</p> : null}
            </>
          ) : null}
        </>
      ) : (
        <p>{t('passport.none')}</p>
      )}
    </section>
  );
}

const TATTOO_KEYS = {
  accepted: 'identification.tattooStatus.accepted',
  accepted_if_legible: 'identification.tattooStatus.acceptedIfLegible',
  not_accepted: 'identification.tattooStatus.notAccepted',
  date_needed: 'identification.tattooStatus.dateNeeded',
} as const;

type PhotoMessageKey =
  | 'photo.tooLarge'
  | 'photo.unsupported'
  | 'photo.infected'
  | 'photo.scanError'
  | 'photo.superseded'
  | 'photo.petNotActive'
  | 'photo.failed';

function photoMessageKey(reason: string): PhotoMessageKey {
  switch (reason) {
    case 'too_large':
      return 'photo.tooLarge';
    case 'unsupported_type':
    case 'unsupported':
      return 'photo.unsupported';
    case 'infected':
      return 'photo.infected';
    case 'scan_error':
      return 'photo.scanError';
    case 'superseded':
      return 'photo.superseded';
    case 'pet_not_active':
      return 'photo.petNotActive';
    default:
      return 'photo.failed';
  }
}

function PhotoManager({ detail, name }: { detail: PetDetail; name: string }): ReactElement {
  const { t } = useTranslation('pets');
  const petId = detail.pet.petId;
  const photo = detail.photo;
  const readOnly = detail.derived.readOnly;
  const upload = useUploadPetPhoto(petId);
  const remove = useDeletePhoto(petId);
  const cropMutation = useCropPhoto(petId);
  const [message, setMessage] = useState<{
    tone: 'success' | 'danger' | 'info';
    text: string;
  } | null>(null);
  const [cropOpen, setCropOpen] = useState(false);
  const cropRef = useRef<Crop | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      abort.current?.abort();
    },
    [],
  );

  const canAdjust = Boolean(photo?.sourceUrl && photo.sourceWidth && photo.sourceHeight);

  function removePhoto(): void {
    remove.mutate(undefined, {
      onSuccess: () => {
        setMessage({ tone: 'success', text: t('photo.removed') });
      },
      onError: () => {
        setMessage({ tone: 'danger', text: t('photo.failed') });
      },
    });
  }

  function applyCrop(): void {
    if (!cropRef.current || !photo) return;
    cropMutation.mutate(
      { photoId: photo.photoId, crop: cropRef.current },
      {
        onSuccess: () => {
          setCropOpen(false);
          setMessage({ tone: 'success', text: t('photo.done') });
        },
        onError: () => {
          setMessage({ tone: 'danger', text: t('photo.failed') });
        },
      },
    );
  }

  function onFiles(files: File[]): void {
    const file = files[0];
    if (!file) return;
    abort.current?.abort();
    abort.current = new AbortController();
    setMessage({ tone: 'info', text: t('photo.processing') });
    upload.mutate(
      { file, signal: abort.current.signal },
      {
        onSuccess: (outcome) => {
          if (outcome.outcome === 'ready') setMessage({ tone: 'success', text: t('photo.done') });
          else if (outcome.outcome === 'processing')
            setMessage({ tone: 'info', text: t('photo.stillProcessing') });
          else setMessage({ tone: 'danger', text: t(photoMessageKey(outcome.reason)) });
        },
        onError: (error) => {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          setMessage({ tone: 'danger', text: t('photo.failed') });
        },
      },
    );
  }

  const filesOffline = useOfflineAwareSubmit(onFiles);
  const removeOffline = useOfflineAwareSubmit(removePhoto);
  const cropOffline = useOfflineAwareSubmit(applyCrop);
  const photoOffline = filesOffline.offline;

  return (
    <div className="pets-photo">
      <div className="pets-photo__image">
        <PetAvatar
          src={photo?.displayUrl ?? null}
          species={detail.pet.species}
          alt={photo ? t('profile.photoAlt', { name }) : t('profile.photoPlaceholder', { name })}
          size="lg"
        />
      </div>
      {readOnly ? null : (
        <div className="pets-photo__actions">
          <FilePicker
            groupLabel={t('photo.label')}
            takePhotoLabel={t('photo.take')}
            chooseFilesLabel={photo ? t('photo.change') : t('photo.choose')}
            accept="image/jpeg,image/png,image/heic,image/heif,image/webp"
            hint={t('photo.hint')}
            disabled={upload.isPending || photoOffline}
            onFiles={(files) => {
              void filesOffline.submit(files);
            }}
          />
          {canAdjust ? (
            <Button
              variant="secondary"
              disabled={photoOffline}
              onClick={() => {
                setCropOpen(true);
              }}
            >
              {t('photo.crop.adjust')}
            </Button>
          ) : null}
          {photo ? (
            <Button
              variant="ghost"
              disabled={removeOffline.disabled}
              loading={remove.isPending}
              loadingLabel={t('photo.processing')}
              onClick={() => {
                void removeOffline.submit();
              }}
            >
              {t('photo.remove')}
            </Button>
          ) : null}
        </div>
      )}
      {readOnly ? null : <OfflineNote offline={photoOffline} />}
      <div className="pets-photo__status" role="status">
        {message ? (
          <Alert tone={message.tone} role={message.tone === 'danger' ? 'alert' : 'status'}>
            {message.text}
          </Alert>
        ) : null}
      </div>
      {photo?.sourceUrl && photo.sourceWidth && photo.sourceHeight ? (
        <Dialog
          open={cropOpen}
          onClose={() => {
            setCropOpen(false);
          }}
          busy={cropMutation.isPending}
          title={t('photo.crop.title')}
          description={t('photo.crop.intro')}
          actions={
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  setCropOpen(false);
                }}
                disabled={cropMutation.isPending}
              >
                {t('photo.crop.cancel')}
              </Button>
              <Button
                disabled={cropOffline.disabled}
                loading={cropMutation.isPending}
                loadingLabel={t('photo.processing')}
                onClick={() => {
                  void cropOffline.submit();
                }}
              >
                {t('photo.crop.apply')}
              </Button>
            </>
          }
        >
          <ImageCropper
            src={photo.sourceUrl}
            naturalWidth={photo.sourceWidth}
            naturalHeight={photo.sourceHeight}
            label={t('photo.crop.area')}
            zoomLabel={t('photo.crop.zoom')}
            horizontalLabel={t('photo.crop.horizontal')}
            verticalLabel={t('photo.crop.vertical')}
            {...(photo.crop ? { initialCrop: photo.crop } : {})}
            onChange={(crop) => {
              cropRef.current = crop;
            }}
          />
        </Dialog>
      ) : null}
    </div>
  );
}

function StatusActions({
  detail,
  name,
  onDelete,
  onReload,
}: {
  detail: PetDetail;
  name: string;
  onDelete: () => void;
  onReload: () => void;
}): ReactElement {
  const { t } = useTranslation('pets');
  const petId = detail.pet.petId;
  const change = useChangePetStatus(petId);
  const [pending, setPending] = useState<Exclude<PetVisibleStatus, 'active'> | null>(null);
  const [announce, setAnnounce] = useState('');
  const error = change.isError ? petErrorState(change.error) : null;
  const offline = useOfflineAwareSubmit(apply);

  function apply(status: PetVisibleStatus): void {
    change.mutate(
      { version: detail.pet.version, status },
      {
        onSuccess: () => {
          setPending(null);
          setAnnounce(t('statusActions.changed', { name, status: t(`status.${status}`) }));
        },
        onError: () => {
          setPending(null);
        },
      },
    );
  }

  return (
    <section aria-labelledby="pet-status" className="pets-section">
      <h2 id="pet-status">{t('statusActions.title')}</h2>
      <div className="page-actions">
        {detail.pet.status === 'active' ? (
          <>
            <Button
              variant="secondary"
              disabled={offline.disabled}
              onClick={() => {
                setPending('deceased');
              }}
            >
              {t('statusActions.markDeceased')}
            </Button>
            <Button
              variant="secondary"
              disabled={offline.disabled}
              onClick={() => {
                setPending('rehomed');
              }}
            >
              {t('statusActions.markRehomed')}
            </Button>
          </>
        ) : (
          <Button
            disabled={offline.disabled}
            loading={change.isPending}
            loadingLabel={t('form.saving')}
            onClick={() => {
              void offline.submit('active');
            }}
          >
            {t('form.readOnly.reactivate', { name })}
          </Button>
        )}
        <Button variant="danger" disabled={offline.disabled} onClick={onDelete}>
          {t('delete.open', { name })}
        </Button>
      </div>
      <OfflineNote offline={offline.offline} />
      <div role="status" className="pets-section__live">
        {announce}
      </div>
      {error ? (
        error.kind === 'limit_reached' ? (
          <Alert tone="warning" title={t('limit.title')}>
            <p>{t('limit.reactivateBody', { name, max: error.max ?? '' })}</p>
            <Link to="/app/pets">{t('limit.goToList')}</Link>
          </Alert>
        ) : error.kind === 'version_conflict' ? (
          <Alert tone="warning" title={t('form.conflict.title')}>
            <p>{t('form.conflict.body')}</p>
            <Button variant="secondary" onClick={onReload}>
              {t('form.conflict.reload')}
            </Button>
          </Alert>
        ) : (
          <Alert tone="danger">{t('statusActions.failed')}</Alert>
        )
      ) : null}
      <Dialog
        open={pending !== null}
        onClose={() => {
          setPending(null);
        }}
        busy={change.isPending}
        title={
          pending === 'rehomed'
            ? t('statusActions.confirmRehomed', { name })
            : t('statusActions.confirmDeceased', { name })
        }
        description={t('statusActions.archiveExplanation')}
        actions={
          <>
            <Button
              variant="secondary"
              disabled={change.isPending}
              onClick={() => {
                setPending(null);
              }}
            >
              {t('statusActions.cancel')}
            </Button>
            <Button
              disabled={offline.disabled}
              loading={change.isPending}
              loadingLabel={t('form.saving')}
              onClick={() => {
                if (pending) void offline.submit(pending);
              }}
            >
              {t('statusActions.confirm')}
            </Button>
          </>
        }
      />
    </section>
  );
}

function ProfileBody({
  detail,
  onReload,
}: {
  detail: PetDetail;
  onReload: () => void;
}): ReactElement {
  const { t } = useTranslation('pets');
  const { t: tImports } = useTranslation('imports');
  const { t: tReports } = useTranslation('reports');
  const reportsReady = useReportsI18nReady();
  const format = useUserFormat();
  const navigate = useNavigate();
  const location = useLocation();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [saveKind] = useState<'created' | 'saved' | null>(() => {
    const value = (location.state as { petForm?: unknown } | null)?.petForm;
    return value === 'created' || value === 'saved' ? value : null;
  });
  const { pet, derived } = detail;
  const name = pet.name;
  const notice =
    saveKind === 'created' ? t('form.created', { name }) : saveKind ? t('form.saved') : null;

  // One-shot message after PetFormPage saved: clear the history state so a reload does not repeat it.
  useEffect(() => {
    if (saveKind) void navigate(location.pathname, { replace: true, state: null });
  }, [saveKind, location.pathname, navigate]);

  const na = t('profile.notRecorded');
  const items: DescriptionItem[] = [
    { key: 'species', term: t('profile.fields.species'), description: t(`species.${pet.species}`) },
    {
      key: 'status',
      term: t('profile.fields.status'),
      description: t(`status.${pet.status}`),
    },
    {
      key: 'sex',
      term: t('profile.fields.sex'),
      description: pet.sex ? t(`sex.${pet.sex}`) : na,
    },
    {
      key: 'neutered',
      term: t('profile.fields.neutered'),
      description:
        pet.neutered === true ? t('neutered.yes') : pet.neutered === false ? t('neutered.no') : na,
    },
    { key: 'birth', term: t('form.fields.birthDate'), description: birthText(pet, t, format) },
    {
      key: 'breed',
      term: t('profile.fields.breed'),
      description: pet.breed ? <UserText>{pet.breed}</UserText> : na,
    },
    {
      key: 'colour',
      term: t('profile.fields.colour'),
      description: pet.colour ? <UserText>{pet.colour}</UserText> : na,
    },
  ];

  return (
    <>
      <PageHeading>
        <UserText>{name}</UserText>
      </PageHeading>
      <div className="pets-toast" role="status">
        {notice ? <p className="pets-toast__text">{notice}</p> : null}
      </div>
      <ActiveConditions petId={pet.petId} />
      <p className="pets-page__switch">
        <Link to="/app/pets">{t('profile.backToList')}</Link>
      </p>
      {derived.readOnly ? (
        <Alert tone="info">
          <p>{t('readOnly.notice', { name })}</p>
          <p>{t('readOnly.reactivateHint')}</p>
        </Alert>
      ) : null}
      <PhotoManager detail={detail} name={name} />
      <section aria-labelledby="pet-about" className="pets-section">
        <h2 id="pet-about">{t('profile.sections.about')}</h2>
        <DescriptionList items={items} />
        {pet.frenchCategory ? (
          <p>
            {t('frenchCategory.label')}:{' '}
            {t(
              pet.frenchCategory === 'cat1'
                ? 'frenchCategory.category1'
                : pet.frenchCategory === 'cat2'
                  ? 'frenchCategory.category2'
                  : 'frenchCategory.none',
            )}{' '}
            <a href={SERVICE_PUBLIC_DOG_CATEGORY_URL} target="_blank" rel="noopener noreferrer">
              {t('frenchCategory.linkText')} {t('frenchCategory.linkNewTab')}
            </a>
          </p>
        ) : null}
        {pet.notes ? (
          <>
            <h3>{t('profile.sections.notes')}</h3>
            <UserText as="p">{pet.notes}</UserText>
          </>
        ) : null}
        <p className="pets-section__meta">
          {t('profile.lastModified', { date: format.formatDateTime(pet.updatedAt) })}
        </p>
      </section>
      <IdentificationSection detail={detail} t={t} format={format} />
      <PassportSection detail={detail} t={t} format={format} />
      <VaccinationStatus petId={pet.petId} />
      <RabiesPanel petId={pet.petId} />
      <ActiveCourses petId={pet.petId} />
      <LatestRecords petId={pet.petId} readOnly={derived.readOnly} />
      <PetDocuments petId={pet.petId} petName={name} />
      <PrimaryVetCard
        petId={pet.petId}
        petName={name}
        primaryVetContactId={pet.primaryVetContactId}
        readOnly={derived.readOnly}
      />
      <div className="page-actions">
        {derived.readOnly ? null : (
          <Link to={`/app/pets/${encodeURIComponent(pet.petId)}/edit`} className="button">
            {t('profile.edit')}
          </Link>
        )}
        <Link
          to={`/app/pets/${encodeURIComponent(pet.petId)}/weight`}
          className="button button--secondary"
        >
          {t('profile.weightLink')}
        </Link>
        {reportsReady ? (
          <Link to={summaryPath(pet.petId)} className="button button--secondary">
            {tReports('entry')}
          </Link>
        ) : null}
        {derived.readOnly ? null : (
          <ImportEntry
            to={`/app/imports/new?petId=${encodeURIComponent(pet.petId)}`}
            className="button button--secondary"
          >
            {tImports('entry.pet')}
          </ImportEntry>
        )}
      </div>
      <StatusActions
        detail={detail}
        name={name}
        onReload={onReload}
        onDelete={() => {
          setDeleteOpen(true);
        }}
      />
      <DeletePetDialog
        open={deleteOpen}
        petId={pet.petId}
        name={name}
        onClose={() => {
          setDeleteOpen(false);
        }}
        onDeleted={() => {
          void navigate('/app/pets', { replace: true });
        }}
      />
    </>
  );
}

export function PetProfilePage(): ReactElement {
  const { t } = useTranslation('pets');
  const { petId = '' } = useParams();
  const query = usePet(petId);

  let body: ReactElement;
  if (query.isPending) {
    body = (
      <div role="status" aria-busy="true" className="pets-profile-skeleton">
        <span className="visually-hidden">{t('profile.loading')}</span>
        <div className="pets-profile-skeleton__block" aria-hidden="true" />
      </div>
    );
  } else if (query.isError) {
    const state = petErrorState(query.error);
    body =
      state.kind === 'not_found' ? (
        <>
          <PageHeading>{t('list.title')}</PageHeading>
          <Alert tone="warning">{t('profile.notFound')}</Alert>
          <Link to="/app/pets">{t('profile.backToList')}</Link>
        </>
      ) : (
        <>
          <PageHeading>{t('list.title')}</PageHeading>
          <Alert tone="danger">
            <p>{t('profile.error')}</p>
            <Button
              variant="secondary"
              onClick={() => {
                void query.refetch();
              }}
            >
              {t('list.retry')}
            </Button>
          </Alert>
        </>
      );
  } else {
    body = (
      <ProfileBody
        detail={query.data}
        onReload={() => {
          void query.refetch();
        }}
      />
    );
  }
  return <section className="page pets-page">{body}</section>;
}
