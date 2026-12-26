// "Documents" section of the pet profile [US-043] [FR-115] [FR-116] (CL-13): the pet's 5 latest documents and
// "See all" (the vault filtered on the pet). Reserved height while loading; loading, empty, error and list states.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { useDocuments } from '../../api/documents.ts';
import { Alert, Button, Skeleton, UserText } from '../../components/ui/index.ts';
import { DocumentStatus } from '../../documents/components/DocumentStatus.tsx';
import '../../styles/documents.css';
import '../../styles/pets.css';

const LATEST = 5;

export interface PetDocumentsProps {
  petId: string;
  petName: string;
}

export function PetDocuments({ petId, petName }: PetDocumentsProps): ReactElement {
  const { t } = useTranslation('documents');
  const format = useUserFormat();
  const list = useDocuments({ petId, limit: LATEST });
  const items = list.data?.pages[0]?.items.slice(0, LATEST) ?? [];
  const vault = `/app/documents?pet=${encodeURIComponent(petId)}`;

  let body: ReactElement;
  if (list.isPending) {
    body = <Skeleton size="list" label={t('loading')} />;
  } else if (list.isError) {
    body = (
      <>
        <Alert tone="danger">{t('error')}</Alert>
        <Button
          variant="secondary"
          onClick={() => {
            void list.refetch();
          }}
        >
          {t('retry')}
        </Button>
      </>
    );
  } else if (items.length === 0) {
    body = (
      <>
        <h3 className="pets-documents__empty">{t('empty.pet.title', { petName })}</h3>
        <p>{t('empty.pet.body')}</p>
      </>
    );
  } else {
    body = (
      <ul className="pets-health__list">
        {items.map((item) => {
          const meta = item.docDate
            ? t('list.meta', {
                type: t(`type.${item.docType}`),
                date: format.formatDate(item.docDate),
              })
            : t(`type.${item.docType}`);
          return (
            <li key={item.docId} className="pets-health__item">
              <p className="pets-health__line">
                {item.status === 'available' ? (
                  <Link
                    to={`/app/documents/${encodeURIComponent(item.docId)}`}
                    aria-label={t('list.open', { title: item.title })}
                  >
                    <UserText>{item.title}</UserText>
                  </Link>
                ) : (
                  <strong>
                    <UserText>{item.title}</UserText>
                  </strong>
                )}
              </p>
              <p className="pets-health__line">{meta}</p>
              <DocumentStatus status={item.status} reason={item.reason} />
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <section aria-labelledby="pet-documents" className="pets-section">
      <h2 id="pet-documents">{t('petSection.title')}</h2>
      {body}
      <div className="pets-health__actions">
        <Link to={vault}>{t('petSection.seeAll')}</Link>
        {list.isSuccess && items.length === 0 ? (
          <Link to={vault}>{t('petSection.add')}</Link>
        ) : null}
      </div>
    </section>
  );
}
