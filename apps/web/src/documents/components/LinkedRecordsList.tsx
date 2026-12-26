// Records linked to a document [US-043] [FR-117] (CL-10): each line opens the record (005 detail route).
import { type LinkedRecord } from '@truffe-pet-health/shared/api/documents';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { UserText } from '../../components/ui/index.ts';
import '../../styles/documents.css';

export interface LinkedRecordsListProps {
  records: readonly LinkedRecord[];
  /** Formats a local date (`YYYY-MM-DD`) for the account. */
  formatDate: (date: string) => string;
  /** Names of pets by id (user text), shown when a document is linked to records of several pets. */
  petNames?: ReadonlyMap<string, string>;
}

export function LinkedRecordsList({
  records,
  formatDate,
  petNames,
}: LinkedRecordsListProps): ReactElement {
  const { t } = useTranslation('documents');
  if (records.length === 0) return <p>{t('links.empty')}</p>;
  const showPet = new Set(records.map((r) => r.petId)).size > 1;
  return (
    <ul className="documents-links">
      {records.map((record) => {
        const date = formatDate(record.date);
        const petName = showPet ? petNames?.get(record.petId) : undefined;
        return (
          <li key={`${record.petId}-${record.recordId}`} className="documents-links__item">
            <span className="documents-links__text">
              <UserText>{record.title}</UserText>
              {' · '}
              {date}
              {petName ? (
                <>
                  {' · '}
                  <UserText>{petName}</UserText>
                </>
              ) : null}
            </span>
            <Link
              to={`/app/pets/${encodeURIComponent(record.petId)}/records/${encodeURIComponent(record.recordId)}`}
              aria-label={t('links.openLabel', { title: record.title })}
            >
              {t('links.open')}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
