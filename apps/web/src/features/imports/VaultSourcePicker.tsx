// Vault documents as import sources [US-044] [FR-125] [NFR-022] (CL-02): a button opens a dialog listing the available
// documents of the vault (checkboxes, keyboard), the selection is returned to the wizard.
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useDocuments } from '../../api/documents.ts';
import { Alert, Button, Checkbox, Dialog, Skeleton } from '../../components/ui/index.ts';
import '../../styles/imports.css';

export interface VaultDoc {
  docId: string;
  title: string;
  /** Page count when the vault knows it (an image is 1 page). */
  pages: number;
}

export interface VaultSourcePickerProps {
  selected: readonly VaultDoc[];
  onChange: (docs: VaultDoc[]) => void;
  /** Documents already chosen by the entry point (`?docIds=`): applied once, when the list is loaded. */
  preselectIds?: readonly string[];
  /** How many more sources the import accepts (10 minus files and documents already chosen, plus this selection). */
  maxSelectable: number;
  disabled?: boolean;
}

export function VaultSourcePicker({
  selected,
  onChange,
  preselectIds = [],
  maxSelectable,
  disabled = false,
}: VaultSourcePickerProps): ReactElement {
  const { t } = useTranslation('imports');
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);
  const list = useDocuments({ limit: 50 }, { enabled: open || preselectIds.length > 0 });
  const available = useMemo(
    () =>
      (list.data?.pages.flatMap((p) => p.items) ?? [])
        .filter((d) => d.status === 'available')
        .map((d): VaultDoc => ({ docId: d.docId, title: d.title, pages: d.pages ?? 1 })),
    [list.data],
  );

  const applied = useRef(false);
  useEffect(() => {
    if (applied.current || preselectIds.length === 0 || available.length === 0) return;
    applied.current = true;
    const wanted = new Set(preselectIds);
    onChange(available.filter((d) => wanted.has(d.docId)).slice(0, maxSelectable));
  }, [available, preselectIds, onChange, maxSelectable]);

  const openDialog = (): void => {
    setDraft(selected.map((d) => d.docId));
    setOpen(true);
  };
  const toggle = (id: string, checked: boolean): void => {
    setDraft((d) => (checked ? [...d, id] : d.filter((x) => x !== id)));
  };
  const confirm = (): void => {
    const known = new Map([...selected, ...available].map((d) => [d.docId, d]));
    onChange(draft.flatMap((id) => (known.has(id) ? [known.get(id)!] : [])));
    setOpen(false);
  };

  let body: ReactElement;
  if (list.isPending) {
    body = <Skeleton size="list" label={t('loading')} />;
  } else if (list.isError) {
    body = (
      <Alert tone="danger">
        {t('wizard.vaultError')}{' '}
        <Button
          variant="secondary"
          onClick={() => {
            void list.refetch();
          }}
        >
          {t('retryLoad')}
        </Button>
      </Alert>
    );
  } else if (available.length === 0) {
    body = <p>{t('wizard.vaultEmpty')}</p>;
  } else {
    body = (
      <ul className="imports-vault__list" aria-label={t('wizard.vaultList')}>
        {available.map((d) => {
          const checked = draft.includes(d.docId);
          return (
            <li key={d.docId}>
              <Checkbox
                label={<span translate="no">{d.title}</span>}
                hint={t('wizard.pages', { count: d.pages })}
                checked={checked}
                disabled={!checked && draft.length >= maxSelectable}
                onChange={(e) => {
                  toggle(d.docId, e.currentTarget.checked);
                }}
              />
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <>
      <Button variant="secondary" onClick={openDialog} disabled={disabled}>
        {t('wizard.fromVault')}
      </Button>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title={t('wizard.vaultTitle')}
        className="imports-vault"
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setOpen(false);
              }}
            >
              {t('wizard.cancel')}
            </Button>
            <Button onClick={confirm}>{t('wizard.vaultDone')}</Button>
          </>
        }
      >
        <p role="status" aria-live="polite">
          {t('wizard.vaultSelected', { count: draft.length })}
        </p>
        {body}
        {list.hasNextPage ? (
          <Button
            variant="secondary"
            loading={list.isFetchingNextPage}
            loadingLabel={t('loading')}
            onClick={() => {
              void list.fetchNextPage();
            }}
          >
            {t('wizard.vaultMore')}
          </Button>
        ) : null}
      </Dialog>
    </>
  );
}
