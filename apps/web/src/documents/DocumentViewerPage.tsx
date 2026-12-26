// Document viewer and detail [US-043] [FR-115] [FR-116] [FR-117] [FR-118] [FR-121] [FR-213] [NFR-022]
// (CL-07, CL-09, CL-10, CL-11): page images from `/view` in reserved boxes, page navigation (buttons, PageUp/PageDown),
// zoom steps 100/150/200/300 % by CSS classes (buttons, `+`, `-`, `0`), "Download original" through `/download`,
// fresh short-lived addresses when one expired, metadata edit (409 -> ConflictDialog), linked records and the delete
// confirmation. Addresses live in the TanStack Query memory cache only. The DISC-1 text is the global footer.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import {
  documentErrorState,
  documentKeys,
  refreshDocumentUrls,
  useDeleteDocument,
  useDocument,
  useDocumentPolling,
  useDownloadUrl,
  useViewerUrls,
} from '../api/documents.ts';
import { useActivePets } from '../api/pets.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  Alert,
  Button,
  DescriptionList,
  Skeleton,
  UserText,
  ZOOM_STEPS,
  ZoomControls,
  zoomClass,
  type DescriptionItem,
  type ZoomStep,
} from '../components/ui/index.ts';
import '../styles/documents.css';
import { DeleteDocumentDialog } from './components/DeleteDocumentDialog.tsx';
import { DocumentEditForm } from './components/DocumentEditForm.tsx';
import { DocumentStatus } from './components/DocumentStatus.tsx';
import { LinkedRecordsList } from './components/LinkedRecordsList.tsx';
import { PageImage } from './components/PageImage.tsx';
import { bytesToMegabytes } from './uploadFiles.ts';

/** Fetch new addresses when the current ones expire within this margin. */
const EXPIRY_MARGIN_MS = 15_000;

/** Starts the browser download of a presigned URL (`Content-Disposition: attachment` comes from S3). */
function startDownload(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener noreferrer';
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
}

export function DocumentViewerPage(): ReactElement {
  const { t } = useTranslation(['documents', 'errors']);
  const format = useUserFormat();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const params = useParams();
  const docId = params.docId;

  const [deleted, setDeleted] = useState(false);
  const docQuery = useDocument(deleted ? undefined : docId);
  const doc = docQuery.data;
  const available = doc?.status === 'available';
  const viewer = useViewerUrls(deleted ? undefined : docId, { enabled: available });
  const download = useDownloadUrl(deleted ? undefined : docId, { enabled: false });
  const pets = useActivePets();
  const remove = useDeleteDocument();

  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState<ZoomStep>(100);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | undefined>(undefined);
  const editButton = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const wasEditing = useRef(false);

  // Documents still being checked: poll the status until settled, then reload the detail.
  const checking =
    doc !== undefined && (doc.status === 'pending_upload' || doc.status === 'processing');
  const polling = useDocumentPolling(docId ? [docId] : [], checking);
  useEffect(() => {
    if (polling.done && docId)
      void queryClient.invalidateQueries({ queryKey: documentKeys.detail(docId) });
  }, [polling.done, docId, queryClient]);

  // Focus returns to "Edit details" when the form closes.
  useEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  const petNames = useMemo(
    () => new Map((pets.data?.items ?? []).map((p) => [p.petId, p.name])),
    [pets.data],
  );

  const pages = viewer.data?.pages ?? [];
  const total = pages.length;
  const current = pages.find((p) => p.n === page) ?? pages[0];

  function refresh(): void {
    if (docId) void refreshDocumentUrls(queryClient, docId);
  }
  function goTo(n: number): void {
    if (total === 0) return;
    const next = Math.min(Math.max(n, 1), total);
    if (viewer.data && Date.parse(viewer.data.expiresAt) - EXPIRY_MARGIN_MS <= Date.now()) {
      refresh();
    }
    setPage(next);
    frame.current?.scrollTo?.(0, 0);
  }
  function stepZoom(direction: 1 | -1): void {
    const index = ZOOM_STEPS.indexOf(zoom) + direction;
    const next = ZOOM_STEPS[Math.min(Math.max(index, 0), ZOOM_STEPS.length - 1)];
    if (next !== undefined) setZoom(next);
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const tag = (event.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    switch (event.key) {
      case '+':
      case '=':
        event.preventDefault();
        stepZoom(1);
        break;
      case '-':
      case '_':
        event.preventDefault();
        stepZoom(-1);
        break;
      case '0':
        event.preventDefault();
        setZoom(100);
        break;
      case 'PageDown':
        if (total > 1) {
          event.preventDefault();
          goTo(page + 1);
        }
        break;
      case 'PageUp':
        if (total > 1) {
          event.preventDefault();
          goTo(page - 1);
        }
        break;
      default:
        break;
    }
  }

  async function onDownload(): Promise<void> {
    setDownloadFailed(false);
    const result = await download.refetch();
    // A failed refetch keeps the previous (possibly expired) URL in `data`: never download with it.
    if (result.isError || !result.data) setDownloadFailed(true);
    else startDownload(result.data.url);
  }

  function runDelete(resume: boolean): void {
    if (!doc) return;
    setDeleteError(undefined);
    remove.mutate(resume ? { docId: doc.docId } : { docId: doc.docId, version: doc.version }, {
      onSuccess: () => {
        setDeleted(true);
        setConfirmOpen(false);
        void navigate('/app/documents', { replace: true });
      },
      onError: (error) => {
        const state = documentErrorState(error);
        // The delete may be half done: the detail is refetched and shows "Deletion in progress".
        if (state.kind === 'unavailable' || state.kind === 'version_conflict')
          setConfirmOpen(false);
        setDeleteError(
          state.kind === 'rate_limited' ? t('errors:rateLimited') : t('delete.failed'),
        );
      },
    });
  }

  const back = (
    <p className="documents-viewer__back">
      <Link to="/app/documents">{t('viewer.back')}</Link>
    </p>
  );

  if (docQuery.isPending) {
    return (
      <section className="page documents-viewer" aria-busy="true">
        {back}
        <PageHeading>{t('viewer.title')}</PageHeading>
        <Skeleton size="card" label={t('viewer.loading')} />
      </section>
    );
  }
  if (docQuery.isError || !doc) {
    const gone = docQuery.isError && documentErrorState(docQuery.error).kind === 'not_found';
    return (
      <section className="page documents-viewer">
        {back}
        <PageHeading>{t('viewer.title')}</PageHeading>
        <Alert tone="danger">{gone ? t('viewer.deletedGone') : t('viewer.error')}</Alert>
        {gone ? null : (
          <Button
            variant="secondary"
            onClick={() => {
              void docQuery.refetch();
            }}
          >
            {t('retry')}
          </Button>
        )}
      </section>
    );
  }

  const sizeText =
    doc.sizeBytes === undefined
      ? undefined
      : format.formatNumber(bytesToMegabytes(doc.sizeBytes), {
          style: 'unit',
          unit: 'megabyte',
          unitDisplay: 'short',
          maximumFractionDigits: 1,
        });
  const details: DescriptionItem[] = [
    { key: 'type', term: t('type.label'), description: t(`type.${doc.docType}`) },
    ...(doc.docDate
      ? [
          {
            key: 'date',
            term: t('edit.field.docDate'),
            description: format.formatDate(doc.docDate),
          },
        ]
      : []),
    {
      key: 'pets',
      term: t('viewer.pets'),
      description:
        doc.petIds.length === 0 ? (
          t('viewer.noPets')
        ) : (
          <>
            {doc.petIds.flatMap((id, index) => {
              const name = petNames.get(id);
              return name === undefined
                ? []
                : [
                    <span key={id}>
                      {index > 0 ? ', ' : ''}
                      <UserText>{name}</UserText>
                    </span>,
                  ];
            })}
          </>
        ),
    },
  ];

  const alt =
    viewer.data?.kind === 'pdf'
      ? t('viewer.pdfPageAlt', { title: doc.title, page: current?.n ?? 1, total })
      : t('viewer.imageAlt', { title: doc.title });

  return (
    <section
      className="page documents-viewer"
      aria-busy={viewer.isPending && available ? true : undefined}
    >
      {back}
      <PageHeading>
        <UserText>{doc.title}</UserText>
      </PageHeading>

      {doc.status === 'deleting' ? (
        <Alert tone="warning" title={t('deleting.title')}>
          <p>{t('deleting.body')}</p>
          <Button
            variant="secondary"
            loading={remove.isPending}
            loadingLabel={t('deleting.retrying')}
            onClick={() => {
              runDelete(true);
            }}
          >
            {t('deleting.retry')}
          </Button>
          {deleteError ? <p role="alert">{deleteError}</p> : null}
        </Alert>
      ) : null}
      {doc.status === 'rejected' ? <DocumentStatus status="rejected" reason={doc.reason} /> : null}
      {checking ? <Alert tone="info">{t('viewer.notAvailable')}</Alert> : null}

      {available ? (
        // The keys are scoped to the viewer (WCAG 2.1.4): they work while the focus is inside it.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <div
          className="documents-viewer__tools"
          role="group"
          aria-label={t('viewer.region')}
          onKeyDown={onKeyDown}
        >
          <div className="documents-viewer__bar">
            <ZoomControls
              zoom={zoom}
              onZoomChange={setZoom}
              groupLabel={t('zoom.label')}
              zoomInLabel={t('zoom.in')}
              zoomOutLabel={t('zoom.out')}
              resetLabel={t('zoom.reset')}
              levelText={format.formatNumber(zoom / 100, { style: 'percent' })}
              keyHint={t('zoom.shortcutHint')}
            />
            {total > 1 ? (
              <div className="documents-viewer__pages">
                <Button
                  variant="secondary"
                  disabled={page <= 1}
                  onClick={() => {
                    goTo(page - 1);
                  }}
                >
                  {t('viewer.previousPage')}
                </Button>
                <span role="status" aria-live="polite" className="documents-viewer__page-text">
                  {t('viewer.page', { page, total })}
                </span>
                <Button
                  variant="secondary"
                  disabled={page >= total}
                  onClick={() => {
                    goTo(page + 1);
                  }}
                >
                  {t('viewer.nextPage')}
                </Button>
              </div>
            ) : null}
            {total > 1 ? <p className="documents-viewer__hint">{t('viewer.pageKeys')}</p> : null}
          </div>

          {/* A scrollable region must be focusable (WCAG 2.1.1) so the keys and the arrows reach it. */}
          <div
            ref={frame}
            className="documents-viewer__frame"
            role="region"
            aria-label={t('viewer.region')}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
          >
            {viewer.isPending ? (
              <Skeleton size="card" label={t('viewer.loading')} />
            ) : viewer.isError || !current ? (
              <div className="documents-viewer__error">
                <Alert tone="danger">{t('viewer.error')}</Alert>
                <Button
                  variant="secondary"
                  onClick={() => {
                    void viewer.refetch();
                  }}
                >
                  {t('retry')}
                </Button>
              </div>
            ) : (
              <div className={zoomClass(zoom)}>
                <PageImage
                  key={current.n}
                  url={current.url}
                  width={current.width}
                  height={current.height}
                  alt={alt}
                  onExpired={refresh}
                />
              </div>
            )}
          </div>
        </div>
      ) : null}

      {available ? (
        <div className="documents-viewer__actions">
          <Button
            loading={download.isFetching}
            loadingLabel={t('viewer.download')}
            onClick={() => {
              void onDownload();
            }}
          >
            {t('viewer.download')}
          </Button>
          <Button
            ref={editButton}
            variant="secondary"
            aria-expanded={editing}
            onClick={() => {
              setSaved(false);
              setEditing(true);
            }}
          >
            {t('edit.open')}
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              setDeleteError(undefined);
              setConfirmOpen(true);
            }}
          >
            {t('delete.open')}
          </Button>
        </div>
      ) : null}
      <div aria-live="polite">
        {downloadFailed ? <Alert tone="danger">{t('viewer.downloadFailed')}</Alert> : null}
        {saved && !editing ? <Alert tone="success">{t('edit.saved')}</Alert> : null}
      </div>

      {editing && available ? (
        <DocumentEditForm
          doc={doc}
          onDone={(outcome) => {
            setSaved(outcome === 'saved');
            setEditing(false);
          }}
        />
      ) : (
        <section aria-labelledby="documents-viewer-details" className="documents-viewer__details">
          <h2 id="documents-viewer-details">{t('viewer.details')}</h2>
          <DescriptionList items={details} />
          {sizeText ? <p>{t('viewer.size', { size: sizeText })}</p> : null}
          <p>{t('viewer.uploadedOn', { date: format.formatDate(doc.createdAt) })}</p>
          {doc.notes ? <UserText as="p">{doc.notes}</UserText> : null}
        </section>
      )}

      <section aria-labelledby="documents-viewer-links" className="documents-viewer__links">
        <h2 id="documents-viewer-links">{t('links.title')}</h2>
        <LinkedRecordsList
          records={doc.linkedRecords}
          formatDate={format.formatDate}
          petNames={petNames}
        />
      </section>

      <DeleteDocumentDialog
        open={confirmOpen}
        title={doc.title}
        busy={remove.isPending}
        errorText={deleteError}
        onCancel={() => {
          setConfirmOpen(false);
        }}
        onConfirm={() => {
          runDelete(false);
        }}
      />
    </section>
  );
}
