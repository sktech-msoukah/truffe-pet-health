// Status of a vault document [US-042] [FR-114] [FR-119] [NFR-022] (CL-04, CL-05, CL-06, CL-11): glyph + visible text,
// never colour alone. `available` shows nothing; `rejected` adds the reason text of the catalogue (CL-06).
import {
  type DocumentReason,
  type DocumentStatus as Status,
} from '@truffe-pet-health/shared/documents/reasons';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

export interface DocumentStatusProps {
  status: Status;
  /** Reason of a `rejected` document (wire code, snake_case). */
  reason?: DocumentReason | undefined;
  className?: string;
}

/** 24x24 stroke paths: clock (checking), cross in circle (rejected), trash (deleting). */
const PATHS: Partial<Record<Status, string>> = {
  pending_upload: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  processing: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  rejected: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9 9l6 6M15 9l-6 6',
  deleting: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
};

export function DocumentStatus({
  status,
  reason,
  className,
}: DocumentStatusProps): ReactElement | null {
  const { t } = useTranslation('documents');
  if (status === 'available') return null;
  const path = PATHS[status];
  return (
    <div
      className={['documents-status', `documents-status--${status}`, className]
        .filter(Boolean)
        .join(' ')}
      data-status={status}
    >
      <span className="documents-status__badge">
        {path ? (
          <svg
            className="documents-status__icon"
            viewBox="0 0 24 24"
            aria-hidden="true"
            focusable="false"
          >
            <path d={path} />
          </svg>
        ) : null}
        <span>{t(`status.${status}`)}</span>
      </span>
      {status === 'rejected' && reason ? (
        <p className="documents-status__reason">{t(`reason.${reason}`)}</p>
      ) : null}
      {status === 'rejected' ? <p className="documents-status__hint">{t('rejectedHint')}</p> : null}
    </div>
  );
}
