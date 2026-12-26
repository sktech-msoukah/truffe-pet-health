// "Documents" section of the record page [US-043] [FR-117] (CL-10): the linked documents, "Link a document" (picker of
// the vault, this pet first), "Upload and link" (the upload dialog of the vault; each file is linked once it is
// `available`, the hint says so while it is being checked and what happens if the page is left), and "Unlink" without
// confirmation, undoable for 10 seconds (the undo links the document again).
import { type RecordView } from '@truffe-pet-health/shared/api/records';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { ApiClientError } from '../../api/client.ts';
import { useLinkDocument, useUnlinkDocument } from '../../api/documents.ts';
import { Alert, Button, UserText } from '../../components/ui/index.ts';
import { DocumentPicker } from '../../documents/components/DocumentPicker.tsx';
import { UploadDialog } from '../../documents/UploadDialog.tsx';

/** Undo window after an unlink (CL-10). */
export const UNDO_MS = 10_000;
/** `LIMIT_REACHED` of a link: 20 documents per record (CL-10). */
const MAX_PER_RECORD = 20;

export interface RecordDocumentsProps {
  petId: string;
  petName: string;
  record: RecordView;
  readOnly: boolean;
  online: boolean;
}

interface Undo {
  docId: string;
  title: string;
}

export function RecordDocuments({
  petId,
  petName,
  record,
  readOnly,
  online,
}: RecordDocumentsProps): ReactElement {
  const { t } = useTranslation('records');
  const { t: td } = useTranslation('documents');
  const format = useUserFormat();
  const link = useLinkDocument();
  const unlink = useUnlinkDocument();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [uploadMounted, setUploadMounted] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [waiting, setWaiting] = useState(false);
  // Some uploaded files were still being checked when the 3-minute polling ended (MINOR-6).
  const [stillChecking, setStillChecking] = useState(false);
  const undoRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordId = record.recordId;
  const docs = record.documents;
  const canEdit = !readOnly && online;

  // Focus (WCAG 2.4.3): the Unlink button leaves with its row, so the Undo button takes the focus at once.
  const undoShown = undo !== null;
  useEffect(() => {
    if (undoShown) undoRef.current?.focus();
  }, [undoShown]);

  /** The Undo button is going away: keep the focus in the section (its heading) if it was on it. */
  const rescueFocus = (): void => {
    const active = document.activeElement;
    if (active === undoRef.current || active === document.body) headingRef.current?.focus();
  };

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const failure = (e: unknown, fallback: string): string =>
    e instanceof ApiClientError &&
    e.code === 'LIMIT_REACHED' &&
    e.details?.limit !== 'links_per_document'
      ? t('link.limit', { max: MAX_PER_RECORD })
      : fallback;

  const clearUndo = (): void => {
    rescueFocus();
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setUndo(null);
  };

  const linkOne = async (docId: string): Promise<boolean> => {
    try {
      await link.mutateAsync({ petId, recordId, docId });
      return true;
    } catch (e) {
      setError(failure(e, t('link.failed')));
      return false;
    }
  };

  const onPick = (docId: string): void => {
    setError(null);
    setMessage(null);
    void linkOne(docId).then((ok) => {
      if (ok) {
        setPickerOpen(false);
        setMessage(t('link.linked'));
      }
    });
  };

  const onAvailable = (ids: readonly string[], pendingIds: readonly string[] = []): void => {
    setWaiting(false);
    setStillChecking(pendingIds.length > 0);
    setError(null);
    void (async () => {
      let linked = 0;
      for (const id of ids) {
        if (await linkOne(id)) linked += 1;
      }
      if (linked > 0) setMessage(t('link.linked'));
    })();
  };

  const onUnlink = (docId: string, title: string): void => {
    setError(null);
    setMessage(null);
    clearUndo();
    unlink.mutate(
      { petId, recordId, docId },
      {
        onSuccess: () => {
          setMessage(t('link.unlinked'));
          setUndo({ docId, title });
          timer.current = setTimeout(() => {
            timer.current = null;
            rescueFocus();
            setUndo(null);
          }, UNDO_MS);
        },
        onError: () => {
          setError(t('link.failed'));
        },
      },
    );
  };

  const onUndo = (): void => {
    if (!undo) return;
    const { docId } = undo;
    clearUndo();
    setError(null);
    void linkOne(docId).then((ok) => {
      if (ok) setMessage(t('link.linked'));
    });
  };

  return (
    <section aria-labelledby="record-documents" className="records-section">
      <h2 id="record-documents" ref={headingRef} tabIndex={-1}>
        {t('documents.title')}
      </h2>
      {docs.length === 0 ? (
        <p>{t('documents.empty')}</p>
      ) : (
        <ul className="records-linked">
          {docs.map((doc) => {
            const title = doc.title ?? t('documents.open');
            const meta = [
              doc.docType ? td(`type.${doc.docType}`) : null,
              doc.docDate ? format.formatDate(doc.docDate) : null,
            ].filter((part): part is string => part !== null);
            return (
              <li key={doc.docId} className="records-linked__item records-doc">
                <span className="records-doc__text">
                  <Link to={`/app/documents/${encodeURIComponent(doc.docId)}`}>
                    <UserText>{title}</UserText>
                  </Link>
                  {meta.length > 0 ? (
                    <span className="records-linked__note"> · {meta.join(' · ')}</span>
                  ) : null}
                </span>
                {canEdit ? (
                  <Button
                    variant="ghost"
                    disabled={unlink.isPending}
                    aria-label={t('link.unlinkLabel', { title })}
                    onClick={() => {
                      onUnlink(doc.docId, title);
                    }}
                  >
                    {t('link.unlink')}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <div role="status" aria-live="polite" className="records-doc__status">
        {message ? <p>{message}</p> : null}
        {undo ? (
          <Button ref={undoRef} variant="secondary" onClick={onUndo}>
            {t('link.undo')}
          </Button>
        ) : null}
        {waiting ? <p>{t('link.pending')}</p> : null}
        {stillChecking ? <p>{td('stillChecking')}</p> : null}
      </div>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {waiting ? <p className="ui-field__hint">{t('link.leftEarly')}</p> : null}

      {canEdit ? (
        <div className="page-actions records-doc__actions">
          <Button
            variant="secondary"
            onClick={() => {
              setPickerOpen(true);
            }}
          >
            {t('link.link')}
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              setStillChecking(false);
              setUploadMounted(true);
              setUploadOpen(true);
            }}
          >
            {t('link.upload')}
          </Button>
        </div>
      ) : null}

      <DocumentPicker
        open={pickerOpen}
        onClose={() => {
          setPickerOpen(false);
        }}
        petId={petId}
        petName={petName}
        excludeIds={docs.map((d) => d.docId)}
        busy={link.isPending}
        onPick={(doc) => {
          onPick(doc.docId);
        }}
      />
      {uploadMounted ? (
        <UploadDialog
          open={uploadOpen}
          onClose={() => {
            setUploadOpen(false);
          }}
          defaultPetIds={[petId]}
          title={t('link.uploadTitle')}
          onUploaded={() => {
            setWaiting(true);
          }}
          onAvailable={onAvailable}
        />
      ) : null}
    </section>
  );
}
