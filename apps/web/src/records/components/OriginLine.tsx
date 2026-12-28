// Origin line of a record [US-030] [FR-081] (CL-13): "Entered by you · created … · modified …", or for an AI import
// "Imported with AI, confirmed by you on …" + "View source document" (only when the document link exists).
import { type RecordOrigin } from '@truffe-pet-health/shared/api/records';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';

export interface OriginLineProps {
  origin: RecordOrigin;
  /** ISO instants of the record view. */
  createdAt: string;
  updatedAt: string;
  petId: string;
  className?: string;
}

/** Dates go through `useUserFormat()` (owner zone and language). */
export function OriginLine({
  origin,
  createdAt,
  updatedAt,
  petId,
  className,
}: OriginLineProps): ReactElement {
  const { t } = useTranslation('records');
  const format = useUserFormat();
  const isAi = origin.type === 'ai-import';
  const text = isAi
    ? t('origin.aiImport', {
        // CL-08: when confirmedAt is absent (import before it was stored), use createdAt, never an empty date.
        date: format.formatDate(origin.confirmedAt ?? createdAt),
      })
    : t('origin.manual', {
        created: format.formatDate(createdAt),
        modified: format.formatDate(updatedAt),
      });
  return (
    <p className={['records-origin', className].filter(Boolean).join(' ')}>
      <span className="records-origin__text">{text}</span>
      {isAi && origin.sourceDocumentId ? (
        <>
          {' '}
          <Link
            className="records-origin__link"
            to={`/app/pets/${encodeURIComponent(petId)}/documents/${encodeURIComponent(origin.sourceDocumentId)}`}
          >
            {t('origin.viewSource')}
          </Link>
        </>
      ) : null}
    </p>
  );
}
