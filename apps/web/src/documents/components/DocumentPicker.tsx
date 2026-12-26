// Document picker of the record page [US-043] [FR-117] (CL-10): the `available` documents of the vault, those of this
// pet first, with a title search. Choosing one hands it to the host (which links it). A document not yet attached to
// the pet says that linking attaches it.
import { useMemo, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { useDocuments, type DocumentListItem } from '../../api/documents.ts';
import { Alert, Button, Dialog, Skeleton, TextField, UserText } from '../../components/ui/index.ts';
import '../../styles/documents.css';

export interface DocumentPickerProps {
  open: boolean;
  onClose: () => void;
  petId: string;
  petName: string;
  /** Documents already linked to the record (not offered again). */
  excludeIds: readonly string[];
  onPick: (doc: DocumentListItem) => void;
  /** A link is being written: the choices are disabled. */
  busy?: boolean;
}

/** This pet's documents first, then the others; the vault order (newest first) is kept inside each group. */
export function orderForPet(items: readonly DocumentListItem[], petId: string): DocumentListItem[] {
  const mine = items.filter((d) => d.petIds.includes(petId));
  const others = items.filter((d) => !d.petIds.includes(petId));
  return [...mine, ...others];
}

export function DocumentPicker({
  open,
  onClose,
  petId,
  petName,
  excludeIds,
  onPick,
  busy = false,
}: DocumentPickerProps): ReactElement {
  const { t } = useTranslation('documents');
  const { t: tr } = useTranslation('records');
  const format = useUserFormat();
  const [search, setSearch] = useState('');
  const query = useDocuments({}, { enabled: open });
  const pages = query.data?.pages;
  const items = useMemo(() => {
    const all = (pages ?? []).flatMap((p) => (Array.isArray(p.items) ? p.items : []));
    const needle = search.trim().toLocaleLowerCase();
    return orderForPet(
      all.filter(
        (d) =>
          d.status === 'available' &&
          !excludeIds.includes(d.docId) &&
          (needle === '' || d.title.toLocaleLowerCase().includes(needle)),
      ),
      petId,
    );
  }, [pages, excludeIds, search, petId]);

  let body: ReactElement;
  if (query.isPending) {
    body = <Skeleton size="list" label={t('loading')} />;
  } else if (query.isError) {
    body = (
      <>
        <Alert tone="danger">{t('error')}</Alert>
        <Button
          variant="secondary"
          onClick={() => {
            void query.refetch();
          }}
        >
          {t('retry')}
        </Button>
      </>
    );
  } else if (items.length === 0 && !query.hasNextPage) {
    body = <p role="status">{t('links.noneAvailable')}</p>;
  } else {
    body = (
      <>
        <ul className="documents-picker__list" aria-label={t('links.pick')}>
          {items.map((doc) => (
            <li key={doc.docId} className="documents-picker__item">
              <button
                type="button"
                className="documents-picker__choice"
                disabled={busy}
                onClick={() => {
                  onPick(doc);
                }}
              >
                <span className="documents-picker__title">
                  <UserText>{doc.title}</UserText>
                </span>
                <span className="documents-picker__meta">
                  {doc.docDate
                    ? t('list.meta', {
                        type: t(`type.${doc.docType}`),
                        date: format.formatDate(doc.docDate),
                      })
                    : t(`type.${doc.docType}`)}
                </span>
                {doc.petIds.includes(petId) ? null : (
                  <span className="documents-picker__meta">{tr('link.petRule', { petName })}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
        {query.hasNextPage ? (
          <Button
            variant="secondary"
            loading={query.isFetchingNextPage}
            loadingLabel={t('loading')}
            onClick={() => {
              void query.fetchNextPage();
            }}
          >
            {t('loadMore')}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      title={t('links.linkTitle')}
      actions={
        <Button variant="secondary" onClick={onClose}>
          {t('upload.cancel')}
        </Button>
      }
    >
      <TextField
        label={t('links.searchLabel')}
        type="search"
        autoComplete="off"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
        }}
      />
      {body}
    </Dialog>
  );
}
