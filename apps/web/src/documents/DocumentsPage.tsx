// Documents vault [US-042] [FR-114] [FR-115] [FR-119] [FR-120] [NFR-022] (CL-02, CL-04, CL-08, CL-11): usage meter,
// type chips and pet filter (in the URL), list with reserved thumbnails, statuses and rejection reasons, "Upload
// again", "Deletion in progress" + "Try again", empty / no-match / error states, pages through the signed cursor.
// The DISC-1 text is the footer of the app layout (it wraps every screen of `/app`).
import { DOC_TYPES, type DocType } from '@truffe-pet-health/shared/documents/doc-types';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import {
  documentErrorState,
  documentKeys,
  isSettledStatus,
  useDeleteDocument,
  useDocumentPolling,
  useDocuments,
  useStorageUsage,
  type DocumentListItem,
} from '../api/documents.ts';
import { useActivePets } from '../api/pets.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import { useAllowanceGate } from '../features/imports/useAllowanceGate.ts';
import {
  Alert,
  Button,
  Checkbox,
  FilterChips,
  Select,
  Skeleton,
  UsageMeter,
  UserText,
  usageLevel,
} from '../components/ui/index.ts';
import '../styles/documents.css';
import { DocumentCard } from './components/DocumentCard.tsx';
import { UploadDialog } from './UploadDialog.tsx';
import { bytesToMegabytes } from './uploadFiles.ts';

const MAX_IMPORT_DOCS = 10;
const PET_ID = /^[0-9A-Za-z]{26}$/;

function typesOf(raw: string | null): DocType[] {
  if (!raw) return [];
  const wanted = new Set(raw.split(','));
  return DOC_TYPES.filter((type) => wanted.has(type));
}

const IMPORT_REASON_ID = 'documents-import-reason';

export function DocumentsPage(): ReactElement {
  const { t } = useTranslation(['documents', 'errors']);
  const { t: tImports } = useTranslation('imports');
  const importGate = useAllowanceGate();
  const format = useUserFormat();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const petParam = params.get('pet') ?? '';
  const petId = PET_ID.test(petParam) ? petParam : '';
  const typesRaw = params.get('types');
  const types = useMemo(() => typesOf(typesRaw), [typesRaw]);
  const filtered = petId !== '' || types.length > 0;

  const pets = useActivePets();
  const usage = useStorageUsage();
  const filters = useMemo(
    () => ({ ...(petId ? { petId } : {}), ...(types.length > 0 ? { types } : {}) }),
    [petId, types],
  );
  const list = useDocuments(filters);
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);

  // 007 [FR-123]: pick vault documents to import with AI (`/app/imports/new?docIds=`, at most 10).
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const selectButton = useRef<HTMLButtonElement>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [retryItem, setRetryItem] = useState<DocumentListItem | null>(null);
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const remove = useDeleteDocument();

  // Documents still being checked: poll them (CL-04) and refresh the list once one is settled.
  const pendingIds = useMemo(
    () => items.filter((i) => !isSettledStatus(i.status)).map((i) => i.docId),
    [items],
  );
  const polling = useDocumentPolling(pendingIds, pendingIds.length > 0);
  const refreshed = useRef('');
  useEffect(() => {
    const settled = pendingIds.filter((id) => {
      const item = polling.byId.get(id);
      return item !== undefined && isSettledStatus(item.status);
    });
    const key = settled.join(',');
    if (key === '' || refreshed.current === key) return;
    refreshed.current = key;
    void queryClient.invalidateQueries({ queryKey: documentKeys.listAll });
    void queryClient.invalidateQueries({ queryKey: documentKeys.usage });
  }, [pendingIds, polling.byId, queryClient]);

  const petNames = useMemo(
    () => new Map((pets.data?.items ?? []).map((p) => [p.petId, p.name])),
    [pets.data],
  );

  function update(next: { pet?: string; types?: readonly string[] }): void {
    const merged = { pet: next.pet ?? petId, types: next.types ?? types };
    const out = new URLSearchParams();
    if (merged.pet) out.set('pet', merged.pet);
    if (merged.types.length > 0) out.set('types', merged.types.join(','));
    setParams(out, { replace: true });
  }
  function toggle(type: DocType): void {
    update({
      types: types.includes(type)
        ? types.filter((x) => x !== type)
        : DOC_TYPES.filter((x) => x === type || types.includes(x)),
    });
  }
  function clear(): void {
    setParams(new URLSearchParams(), { replace: true });
  }

  function run(item: DocumentListItem, resume: boolean): void {
    setBusyId(item.docId);
    setActionErrors((e) => ({ ...e, [item.docId]: '' }));
    remove.mutate(resume ? { docId: item.docId } : { docId: item.docId, version: item.version }, {
      onError: (error) => {
        const state = documentErrorState(error);
        const message =
          state.kind === 'unavailable'
            ? t('deleting.body')
            : state.kind === 'rate_limited'
              ? t('errors:rateLimited')
              : t('delete.failed');
        setActionErrors((e) => ({ ...e, [item.docId]: message }));
      },
      onSettled: () => {
        setBusyId(null);
      },
    });
  }

  const megabytes = (bytes: number): string =>
    format.formatNumber(bytesToMegabytes(bytes), {
      style: 'unit',
      unit: 'megabyte',
      unitDisplay: 'short',
      maximumFractionDigits: 1,
    });
  const level = usage.data ? usageLevel(usage.data.usedBytes, usage.data.quotaBytes) : 'ok';
  const petName = petId ? (petNames.get(petId) ?? '') : '';
  const options = DOC_TYPES.map((type) => ({ value: type, label: t(`type.${type}`) }));

  const addButton = (
    <Button
      onClick={() => {
        setRetryItem(null);
        setUploadOpen(true);
      }}
    >
      {t('upload.open')}
    </Button>
  );

  let content: ReactElement;
  if (list.isPending) {
    content = <Skeleton size="list" count={4} label={t('loading')} />;
  } else if (list.isError) {
    content = (
      <Alert tone="danger" title={t('error')}>
        <Button
          variant="secondary"
          onClick={() => {
            void list.refetch();
          }}
        >
          {t('retry')}
        </Button>
      </Alert>
    );
  } else if (items.length === 0) {
    content = filtered ? (
      <section className="documents-empty" aria-labelledby="documents-empty-title">
        <h2 id="documents-empty-title">{t('empty.filtered.title')}</h2>
        <p>{t('empty.filtered.body')}</p>
        <Button onClick={clear}>{t('filters.clear')}</Button>
      </section>
    ) : (
      <section className="documents-empty" aria-labelledby="documents-empty-title">
        <h2 id="documents-empty-title">{t('empty.all.title')}</h2>
        <p>{t('empty.all.body')}</p>
        {addButton}
      </section>
    );
  } else {
    content = (
      <>
        <p className="documents-page__count" role="status">
          {t('count', { count: items.length })}
        </p>
        <h2 className="visually-hidden">{t('list.label')}</h2>
        <ul className="documents-list" aria-label={t('list.label')}>
          {items.map((item) => (
            <DocumentCard
              key={item.docId}
              item={item}
              petNames={item.petIds.flatMap((id) => {
                const name = petNames.get(id);
                return name === undefined ? [] : [name];
              })}
              dateText={item.docDate ? format.formatDate(item.docDate) : undefined}
              busy={busyId === item.docId}
              errorText={actionErrors[item.docId] === '' ? undefined : actionErrors[item.docId]}
              onUploadAgain={(target) => {
                setRetryItem(target);
                setUploadOpen(true);
              }}
              onDismiss={(target) => {
                run(target, false);
              }}
              onRetryDelete={(target) => {
                run(target, true);
              }}
            />
          ))}
        </ul>
        {list.hasNextPage ? (
          <Button
            variant="secondary"
            loading={list.isFetchingNextPage}
            loadingLabel={t('loading')}
            onClick={() => {
              void list.fetchNextPage();
            }}
          >
            {t('loadMore')}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <section className="page documents-page" aria-busy={list.isPending || undefined}>
      <PageHeading>{petName ? t('forPet', { petName }) : t('title')}</PageHeading>
      <p className="documents-page__intro">{t('intro')}</p>

      <div className="documents-usage">
        {usage.data ? (
          <>
            <UsageMeter
              label={t('usage.barLabel')}
              used={usage.data.usedBytes}
              max={usage.data.quotaBytes}
              valueText={t('usage.label', {
                used: megabytes(usage.data.usedBytes),
                quota: megabytes(usage.data.quotaBytes),
              })}
            />
            {level === 'full' ? <Alert tone="danger">{t('usage.full')}</Alert> : null}
            {level === 'high' ? <Alert tone="warning">{t('usage.nearFull')}</Alert> : null}
          </>
        ) : usage.isError ? (
          <p>{t('usage.error')}</p>
        ) : (
          <Skeleton size="line" label={t('loading')} />
        )}
      </div>

      <p className="documents-page__add">{addButton}</p>

      <div className="documents-filters" role="search" aria-label={t('filters.label')}>
        <Select
          label={t('filters.pet')}
          value={petId}
          onChange={(e) => {
            update({ pet: e.target.value });
          }}
        >
          <option value="">{t('filters.allPets')}</option>
          {(pets.data?.items ?? []).map((pet) => (
            <option key={pet.petId} value={pet.petId}>
              {pet.name}
            </option>
          ))}
        </Select>
        <FilterChips
          label={t('filters.types')}
          options={options}
          selected={types}
          onToggle={toggle}
        />
        {filtered ? (
          <Button variant="ghost" onClick={clear}>
            {t('filters.clear')}
          </Button>
        ) : null}
      </div>

      {items.some((i) => i.status === 'available') ? (
        <div className="documents-import">
          <Button
            ref={selectButton}
            variant="secondary"
            aria-expanded={selecting}
            {...(importGate.reason
              ? { 'aria-disabled': true, 'aria-describedby': IMPORT_REASON_ID }
              : {})}
            onClick={() => {
              if (importGate.reason) return;
              setSelecting((v) => !v);
              setSelected([]);
            }}
          >
            {tImports('entry.vault')}
          </Button>
          {importGate.reason ? (
            <p id={IMPORT_REASON_ID} className="documents-import__reason">
              {importGate.reason}
            </p>
          ) : null}
          {selecting ? (
            <fieldset className="documents-import__panel">
              <legend>{tImports('entry.vaultLegend')}</legend>
              <p>{tImports('entry.vaultHint')}</p>
              {items
                .filter((i) => i.status === 'available')
                .map((i) => (
                  <Checkbox
                    key={i.docId}
                    label={<UserText>{i.title}</UserText>}
                    checked={selected.includes(i.docId)}
                    disabled={!selected.includes(i.docId) && selected.length >= MAX_IMPORT_DOCS}
                    onChange={(e) => {
                      setSelected((cur) =>
                        e.target.checked ? [...cur, i.docId] : cur.filter((id) => id !== i.docId),
                      );
                    }}
                  />
                ))}
              <div className="documents-import__actions">
                {selected.length > 0 ? (
                  <Link
                    className="ui-button ui-button--primary"
                    to={`/app/imports/new?docIds=${selected.map(encodeURIComponent).join(',')}`}
                  >
                    {tImports('entry.vaultStart', { count: selected.length })}
                  </Link>
                ) : null}
                <Button
                  variant="ghost"
                  onClick={() => {
                    setSelecting(false);
                    setSelected([]);
                    selectButton.current?.focus();
                  }}
                >
                  {tImports('entry.vaultCancel')}
                </Button>
              </div>
            </fieldset>
          ) : null}
        </div>
      ) : null}

      {content}

      <UploadDialog
        open={uploadOpen}
        onClose={() => {
          setUploadOpen(false);
        }}
        defaultPetIds={retryItem ? retryItem.petIds : petId ? [petId] : []}
        {...(retryItem ? { defaultDocType: retryItem.docType } : {})}
      />
    </section>
  );
}
