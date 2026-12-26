// One document of the vault list [US-042] [FR-114] [FR-115] [FR-118] [FR-119] [NFR-022] (CL-04, CL-06, CL-11):
// thumbnail in a reserved `AspectBox` (no layout shift), title, type, date, pets and status. An `available`
// document opens the viewer; a `rejected` one offers "Upload again"; a `deleting` one offers "Try again" (CL-11).
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { type DocumentListItem } from '../../api/documents.ts';
import { AspectBox, Button, UserText } from '../../components/ui/index.ts';
import { DocumentStatus } from './DocumentStatus.tsx';

export interface DocumentCardProps {
  item: DocumentListItem;
  /** Names of the known pets of the document (user text); a document without pet is account-level. */
  petNames: readonly string[];
  /** Document date, already formatted for the account (omitted when the document has none). */
  dateText?: string | undefined;
  /** Rejected document: open the upload dialog again. */
  onUploadAgain: (item: DocumentListItem) => void;
  /** Rejected document: remove it from the list. */
  onDismiss: (item: DocumentListItem) => void;
  /** Document in `deleting`: resume the deletion without `If-Match`. */
  onRetryDelete: (item: DocumentListItem) => void;
  /** An action of this card is running. */
  busy?: boolean;
  /** Translated error of the last action of this card. */
  errorText?: string | undefined;
}

export function DocumentCard({
  item,
  petNames,
  dateText,
  onUploadAgain,
  onDismiss,
  onRetryDelete,
  busy = false,
  errorText,
}: DocumentCardProps): ReactElement {
  const { t } = useTranslation('documents');
  const typeLabel = t(`type.${item.docType}`);
  const available = item.status === 'available';
  const meta = dateText ? t('list.meta', { type: typeLabel, date: dateText }) : typeLabel;
  return (
    <li className="documents-card" data-status={item.status}>
      <div className="documents-card__thumb">
        <AspectBox width={4} height={3}>
          {item.thumbUrl && available ? (
            <img src={item.thumbUrl} alt="" loading="lazy" decoding="async" />
          ) : (
            <span className="documents-card__placeholder" aria-hidden="true">
              <svg viewBox="0 0 24 24" focusable="false">
                <path d="M7 3h7l5 5v13H7zM14 3v5h5" />
              </svg>
            </span>
          )}
        </AspectBox>
      </div>
      <div className="documents-card__body">
        <h3 className="documents-card__title">
          {available ? (
            <Link
              to={`/app/documents/${encodeURIComponent(item.docId)}`}
              className="documents-card__link"
              aria-label={t('list.open', { title: item.title })}
            >
              <UserText>{item.title}</UserText>
            </Link>
          ) : (
            <UserText>{item.title}</UserText>
          )}
        </h3>
        <p className="documents-card__meta">{meta}</p>
        <p className="documents-card__pets">
          {item.petIds.length === 0
            ? t('accountLevel')
            : petNames.map((name, index) => (
                <span key={`${name}-${String(index)}`}>
                  {index > 0 ? ', ' : ''}
                  <UserText>{name}</UserText>
                </span>
              ))}
        </p>
        <DocumentStatus status={item.status} reason={item.reason} />
        {item.status === 'rejected' ? (
          <div className="documents-card__actions">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                onUploadAgain(item);
              }}
            >
              {t('upload.again')}
            </Button>
            <Button
              variant="ghost"
              loading={busy}
              loadingLabel={t('delete.deleting')}
              onClick={() => {
                onDismiss(item);
              }}
            >
              {t('dismiss')}
            </Button>
          </div>
        ) : null}
        {item.status === 'deleting' ? (
          <div className="documents-card__actions">
            <Button
              variant="secondary"
              loading={busy}
              loadingLabel={t('deleting.retrying')}
              onClick={() => {
                onRetryDelete(item);
              }}
            >
              {t('deleting.retry')}
            </Button>
          </div>
        ) : null}
        {errorText ? (
          <p className="documents-card__error" role="alert">
            {errorText}
          </p>
        ) : null}
      </div>
    </li>
  );
}
