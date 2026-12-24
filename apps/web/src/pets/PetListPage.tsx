// Pet list of 003 [US-020] [US-022] [FR-053] [FR-054] [FR-057] [NFR-002] [NFR-022]: active pets with the
// limit state, and the archived view (status and date, paginated). Rows have a fixed height, also while loading.
import { type PetSummary } from '@truffe-pet-health/shared/api/pets';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { useActivePets, useArchivedPets } from '../api/pets.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import { Alert, Button, PetAvatar } from '../components/ui/index.ts';
import '../styles/pets.css';

const SKELETON_ROWS = 3;

function Skeleton({ label }: { label: string }): ReactElement {
  return (
    <div role="status" aria-busy="true" className="pets-list-skeleton">
      <span className="visually-hidden">{label}</span>
      {Array.from({ length: SKELETON_ROWS }, (_, i) => (
        <div key={i} className="pets-row pets-row--skeleton" aria-hidden="true" />
      ))}
    </div>
  );
}

function PetRow({ pet, archived }: { pet: PetSummary; archived: boolean }): ReactElement {
  const { t } = useTranslation('pets');
  const format = useUserFormat();
  const statusText = t(`status.${pet.status}`);
  return (
    <li className="pets-row">
      <PetAvatar src={pet.thumbUrl ?? null} species={pet.species} alt="" size="sm" />
      <div className="pets-row__text">
        <Link
          to={`/app/pets/${encodeURIComponent(pet.petId)}`}
          className="pets-row__name"
          aria-label={t('list.openProfile', { name: pet.name })}
        >
          {pet.name}
        </Link>
        <span className="pets-row__meta">
          {t(`species.${pet.species}`)}
          {archived
            ? ` · ${
                pet.statusChangedAt
                  ? t('list.archivedSince', {
                      status: statusText,
                      date: format.formatDate(pet.statusChangedAt),
                    })
                  : statusText
              }`
            : ''}
        </span>
      </div>
    </li>
  );
}

function ActiveView(): ReactElement {
  const { t } = useTranslation('pets');
  const query = useActivePets();
  if (query.isPending) return <Skeleton label={t('list.loading')} />;
  if (query.isError) {
    return (
      <Alert tone="danger">
        <p>{t('list.error')}</p>
        <Button
          variant="secondary"
          onClick={() => {
            void query.refetch();
          }}
        >
          {t('list.retry')}
        </Button>
      </Alert>
    );
  }
  const { items, limits } = query.data;
  const atLimit = limits.activePets >= limits.maxActivePets;
  return (
    <>
      <div className="pets-toolbar">
        <p className="pets-toolbar__usage">
          {t('list.limitUsage', { count: limits.activePets, max: limits.maxActivePets })}
        </p>
        {atLimit ? (
          <Button disabled aria-describedby="pets-limit-note">
            {t('list.add')}
          </Button>
        ) : (
          <Link to="/app/pets/new" className="button">
            {t('list.add')}
          </Link>
        )}
      </div>
      {atLimit ? (
        <Alert tone="warning" title={t('limit.title')} id="pets-limit-note">
          <p>{t('limit.body', { max: limits.maxActivePets })}</p>
          <p>{t('limit.archivedDoNotCount')}</p>
        </Alert>
      ) : null}
      {items.length === 0 ? (
        <div className="pets-empty">
          <h2>{t('list.empty.title')}</h2>
          <p>{t('list.empty.body')}</p>
          {atLimit ? null : (
            <Link to="/app/pets/new" className="button">
              {t('list.empty.action')}
            </Link>
          )}
        </div>
      ) : (
        <ul className="pets-list">
          {items.map((pet) => (
            <PetRow key={pet.petId} pet={pet} archived={false} />
          ))}
        </ul>
      )}
    </>
  );
}

function ArchivedView(): ReactElement {
  const { t } = useTranslation('pets');
  const query = useArchivedPets();
  if (query.isPending) return <Skeleton label={t('archived.loading')} />;
  if (query.isError) {
    return (
      <Alert tone="danger">
        <p>{t('archived.error')}</p>
        <Button
          variant="secondary"
          onClick={() => {
            void query.refetch();
          }}
        >
          {t('list.retry')}
        </Button>
      </Alert>
    );
  }
  const items = query.data.pages.flatMap((page) => page.items);
  return (
    <>
      <p>{t('archived.intro')}</p>
      {items.length === 0 ? (
        <div className="pets-empty">
          <h2>{t('archived.empty.title')}</h2>
          <p>{t('archived.empty.body')}</p>
        </div>
      ) : (
        <ul className="pets-list">
          {items.map((pet) => (
            <PetRow key={pet.petId} pet={pet} archived />
          ))}
        </ul>
      )}
      {query.hasNextPage ? (
        <Button
          variant="secondary"
          loading={query.isFetchingNextPage}
          loadingLabel={t('list.loading')}
          onClick={() => {
            void query.fetchNextPage();
          }}
        >
          {t('list.loadMore')}
        </Button>
      ) : null}
    </>
  );
}

export function PetListPage(): ReactElement {
  const { t } = useTranslation('pets');
  const [params] = useSearchParams();
  const archived = params.get('view') === 'archived';
  return (
    <section className="page pets-page">
      <PageHeading>{archived ? t('archived.title') : t('list.title')}</PageHeading>
      <p className="pets-page__switch">
        {archived ? (
          <Link to="/app/pets">{t('archived.back')}</Link>
        ) : (
          <Link to="/app/pets?view=archived">{t('list.archivedLink')}</Link>
        )}
      </p>
      {archived ? <ArchivedView /> : <ActiveView />}
    </section>
  );
}
