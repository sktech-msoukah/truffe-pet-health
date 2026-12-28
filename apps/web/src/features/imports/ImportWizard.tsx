// Import wizard [US-044] [FR-123] [FR-124] [FR-125] [FR-126] [NFR-022] [NFR-024] (CL-02, CL-03, CL-04): target (active pet or
// "new pet from a passport"), sources (camera, file picker, vault documents), the CL-02 client checks before any request,
// the DISC-2 notice on the first import (409 ACKNOWLEDGEMENT_REQUIRED), per-file upload progress, then submit.
// Entry points preselect through the URL: `?petId=<petId>` and `?docIds=<id>,<id>`. Nothing is kept in browser storage and
// the presigned forms live in memory only.
import { ImportCreateSchema, type DeclaredMime } from '@truffe-pet-health/shared/api/imports';
import { IMPORT_LIMITS } from '@truffe-pet-health/shared/imports/limits';
import { countPdfPagesEstimate } from '@truffe-pet-health/shared/imports/pdf-count';
import { useCallback, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import { useActivePets } from '../../api/pets.ts';
import { ApiClientError } from '../../api/client.ts';
import { PageHeading } from '../../app/PageHeading.tsx';
import {
  Alert,
  Button,
  CameraOrFileButtons,
  ProgressList,
  Select,
  Skeleton,
  StepIndicator,
  type ProgressItem,
} from '../../components/ui/index.ts';
import { checkFile } from '../../documents/uploadFiles.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import '../../styles/imports.css';
import { type ImportUploadForm, useIdempotencyKey } from './api.ts';
import { AllowanceBanner } from './AllowanceBanner.tsx';
import { useApplyAllowanceError } from './allowance.ts';
import { Disc2Dialog } from './Disc2Dialog.tsx';
import { useCreateImport, useSubmitImport, useUploadImportFiles } from './hooks.ts';
import { useAllowanceGate } from './useAllowanceGate.ts';
import { VaultSourcePicker, type VaultDoc } from './VaultSourcePicker.tsx';

const NEW_PET = 'new_pet';
const PET_ID = /^[0-9A-Za-z]{26}$/;
const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf';

interface Source {
  key: string;
  file: File;
  mime: DeclaredMime;
  /** 1 for an image, the estimate for a PDF, `null` when unknown. */
  pages: number | null;
}

interface Refusal {
  name: string;
  reasonKey: string;
  params?: Record<string, number>;
}

const fileKey = (f: File): string => `${f.name}|${String(f.size)}|${String(f.lastModified)}`;

async function readBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(new Uint8Array(reader.result as ArrayBuffer));
    };
    reader.onerror = () => {
      reject(new Error('read'));
    };
    reader.readAsArrayBuffer(file);
  });
}

type UploadState = Record<
  string,
  { name: string; fraction: number; status: 'pending' | 'uploading' | 'done' | 'error' }
>;

interface Session {
  importId: string;
  uploads: readonly ImportUploadForm[];
  done: ReadonlySet<string>;
}

export function ImportWizard(): ReactElement {
  const { t } = useTranslation(['imports', 'errors']);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const pets = useActivePets();
  const petParam = params.get('petId') ?? '';
  const docsParam = params.get('docIds') ?? '';
  const preselectIds = useMemo(
    () =>
      docsParam
        .split(',')
        .filter((id) => PET_ID.test(id))
        .slice(0, IMPORT_LIMITS.maxFiles),
    [docsParam],
  );

  const [chosen, setChosen] = useState<string | null>(null);
  const activePets = pets.data?.items ?? [];
  const defaultTarget =
    PET_ID.test(petParam) && activePets.some((p) => p.petId === petParam)
      ? petParam
      : (activePets[0]?.petId ?? NEW_PET);
  const target = chosen ?? defaultTarget;
  const gate = useAllowanceGate();
  // 008 CL-01, CL-12: the configured limits win; the absolute 007 limits only apply until the allowance is loaded.
  const maxFiles = gate.allowance?.limits.maxFiles ?? IMPORT_LIMITS.maxFiles;
  const maxPages = gate.allowance?.limits.maxPages ?? IMPORT_LIMITS.maxPagesTotal;
  const applyAllowanceError = useApplyAllowanceError();
  const manualHref =
    target === NEW_PET ? '/app/pets' : `/app/pets/${encodeURIComponent(target)}/records/new`;

  const [files, setFiles] = useState<Source[]>([]);
  const [vault, setVault] = useState<VaultDoc[]>([]);
  const [refused, setRefused] = useState<Refusal[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [uploads, setUploads] = useState<UploadState>({});
  const [disc2, setDisc2] = useState<{ open: boolean; seq?: number }>({ open: false });
  const [busy, setBusy] = useState(false);
  const [noSources, setNoSources] = useState(false);
  const [started, setStarted] = useState(false);
  const session = useRef<Session | null>(null);
  const key = useIdempotencyKey();
  const create = useCreateImport();
  const upload = useUploadImportFiles();
  const submit = useSubmitImport();

  const sourceCount = files.length + vault.length;
  const pageCount =
    files.reduce((n, f) => n + (f.pages ?? 1), 0) + vault.reduce((n, d) => n + d.pages, 0);
  const locked = busy || started;

  const addFiles = useCallback(
    async (picked: File[]): Promise<void> => {
      setNoSources(false);
      const refusals: Refusal[] = [];
      const added: Source[] = [];
      let count = sourceCount;
      let pagesTotal = pageCount;
      const seen = new Set(files.map((f) => f.key));
      for (const file of picked) {
        const refuse = (reasonKey: string, p?: Record<string, number>): void => {
          refusals.push({ name: file.name, reasonKey, ...(p ? { params: p } : {}) });
        };
        const k = fileKey(file);
        if (seen.has(k)) {
          refuse('limits.duplicateFile');
          continue;
        }
        const check = checkFile(file);
        if (!check.ok) {
          refuse(
            check.issue === 'empty_file'
              ? 'limits.emptyFile'
              : check.issue === 'file_too_large'
                ? 'limits.fileTooLarge'
                : 'limits.unsupportedType',
          );
          continue;
        }
        if (count + 1 > maxFiles) {
          refuse('limits.maxFiles', { max: maxFiles });
          continue;
        }
        let pages: number | null = 1;
        if (check.mime === 'application/pdf') {
          const estimate = countPdfPagesEstimate(await readBytes(file));
          pages = estimate === 'unknown' ? null : estimate;
          if (pages !== null && pages > IMPORT_LIMITS.maxPdfPages) {
            refuse('limits.pdfPages', { max: IMPORT_LIMITS.maxPdfPages });
            continue;
          }
        }
        if (pagesTotal + (pages ?? 1) > maxPages) {
          refuse('limits.maxPages', { max: maxPages });
          continue;
        }
        seen.add(k);
        count += 1;
        pagesTotal += pages ?? 1;
        added.push({ key: k, file, mime: check.mime, pages });
      }
      setRefused(refusals);
      if (added.length > 0) setFiles((current) => [...current, ...added]);
    },
    [files, sourceCount, pageCount, maxFiles, maxPages],
  );

  function errorMessage(cause: unknown): string {
    if (cause instanceof ApiClientError) {
      // 400 `too_many_files` / `too_many_pages` carry the configured maximum in `params.max` (CL-12).
      if (cause.status === 400 && Array.isArray(cause.details?.issues)) {
        for (const issue of cause.details.issues as unknown[]) {
          const { code, params } = (issue ?? {}) as { code?: unknown; params?: { max?: unknown } };
          const max = typeof params?.max === 'number' ? params.max : undefined;
          if (code === 'too_many_files') return t('limits.maxFiles', { max: max ?? maxFiles });
          if (code === 'too_many_pages') return t('limits.maxPages', { max: max ?? maxPages });
        }
      }
      if (cause.code === 'RATE_LIMITED') return t('wizard.rateLimited');
      if (cause.code === 'LIMIT_REACHED') {
        const limit = cause.details?.limit;
        const max = typeof cause.details?.max === 'number' ? cause.details.max : undefined;
        if (limit === 'storage_quota') return t('limits.storage');
        // 008 CL-06: the same banner and texts as the first step (the allowance cache is updated by the caller).
        if (limit === 'ai_spend_cap') return t('allowance.paused');
        if (limit === 'monthly_imports' && max !== undefined) return t('limits.monthly', { max });
        if (limit === 'active_pets' && max !== undefined) return t('limits.activePets', { max });
        if (limit === 'import_files') return t('limits.maxFiles', { max: max ?? maxFiles });
        if (limit === 'import_pages') return t('limits.maxPages', { max: max ?? maxPages });
      }
    }
    return t('wizard.failed');
  }

  const run = useCallback(async (): Promise<void> => {
    setError(null);
    if (sourceCount === 0) {
      setNoSources(true);
      return;
    }
    setBusy(true);
    try {
      let current = session.current;
      if (current === null) {
        const body = {
          target:
            target === NEW_PET
              ? { kind: 'new_pet' as const }
              : { kind: 'pet' as const, petId: target },
          ...(files.length > 0
            ? {
                files: files.map((f) => ({
                  mime: f.mime,
                  sizeBytes: f.file.size,
                  ...(f.pages !== null ? { estimatedPages: f.pages } : {}),
                })),
              }
            : {}),
          ...(vault.length > 0 ? { vaultDocIds: vault.map((d) => d.docId) } : {}),
        };
        const parsed = ImportCreateSchema.safeParse(body);
        if (!parsed.success) {
          setError(t('wizard.failed'));
          return;
        }
        let response;
        try {
          response = await create.mutateAsync({ body: parsed.data, idempotencyKey: key.current() });
        } catch (cause) {
          if (cause instanceof ApiClientError && cause.code === 'ACKNOWLEDGEMENT_REQUIRED') {
            const seq = cause.details?.seq;
            key.renew();
            setDisc2(typeof seq === 'number' ? { open: true, seq } : { open: true });
            return;
          }
          throw cause;
        }
        current = {
          importId: response.import.importId,
          uploads: response.uploads,
          done: new Set(),
        };
        session.current = current;
        setStarted(true);
        setUploads(
          Object.fromEntries(
            response.uploads.map((u) => [
              u.fileId,
              {
                name: files[u.index]?.file.name ?? u.fileId,
                fraction: 0,
                status: 'pending' as const,
              },
            ]),
          ),
        );
      }
      const pending = current.uploads.filter((u) => !current.done.has(u.fileId));
      if (pending.length > 0) {
        const done = new Set(current.done);
        const result = await upload.mutateAsync({
          uploads: pending,
          files: files.map((f) => f.file),
          onProgress: (fileId, fraction) => {
            setUploads((s) => ({
              ...s,
              [fileId]: { name: s[fileId]?.name ?? fileId, fraction, status: 'uploading' },
            }));
          },
          onFileDone: (fileId, failure) => {
            if (!failure) done.add(fileId);
            setUploads((s) => ({
              ...s,
              [fileId]: {
                name: s[fileId]?.name ?? fileId,
                fraction: failure ? 0 : 1,
                status: failure ? 'error' : 'done',
              },
            }));
          },
        });
        session.current = { ...current, done };
        if (result.failed.length > 0) {
          setError(t('wizard.failed'));
          return;
        }
      }
      await submit.mutateAsync({ importId: current.importId, idempotencyKey: key.current() });
      void navigate(`/app/imports/${current.importId}`);
    } catch (cause) {
      applyAllowanceError(cause);
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceCount, target, files, vault, create, upload, submit, key, navigate, t]);

  const offline = useOfflineAwareSubmit(run);

  const progressItems: ProgressItem[] = Object.entries(uploads).map(([fileId, state]) => {
    const name = state.name;
    return {
      id: fileId,
      name,
      status: state.status === 'error' ? 'error' : state.status,
      statusLabel:
        state.status === 'done'
          ? t('fileStatus.done')
          : state.status === 'error'
            ? t('fileStatus.failed')
            : t('fileStatus.uploading'),
      progress: Math.round(state.fraction * 100),
      ...(state.status === 'error' ? { error: t('wizard.uploadFailed', { name }) } : {}),
    };
  });
  const uploadedCount = progressItems.filter((i) => i.status === 'done').length;

  const stepIndex = locked ? 2 : sourceCount > 0 ? 2 : 1;
  const steps = [
    { id: 'target', label: t('wizard.steps.target') },
    { id: 'files', label: t('wizard.steps.files') },
    { id: 'submit', label: t('wizard.steps.submit') },
  ];

  if (pets.isPending) {
    return (
      <section className="page imports-page">
        <PageHeading>{t('wizard.title')}</PageHeading>
        <Skeleton size="card" label={t('loading')} />
      </section>
    );
  }

  return (
    <section className="page imports-page" aria-busy={busy || undefined}>
      <PageHeading>{t('wizard.title')}</PageHeading>
      <p>{t('intro')}</p>
      <AllowanceBanner manualHref={manualHref} />
      <StepIndicator
        steps={steps}
        current={stepIndex}
        label={t('wizard.stepsLabel')}
        doneText={t('wizard.stepDone')}
        currentText={t('wizard.stepCurrent')}
        upcomingText={t('wizard.stepUpcoming')}
        summary={t('wizard.stepSummary', { current: stepIndex + 1, total: steps.length })}
      />

      {pets.isError ? (
        <Alert tone="danger">{t('error')}</Alert>
      ) : (
        <div className="imports-wizard__target">
          <Select
            label={t('wizard.targetLabel')}
            hint={activePets.length === 0 ? t('wizard.noPets') : t('wizard.targetHint')}
            value={target}
            disabled={locked}
            onChange={(e) => {
              setChosen(e.currentTarget.value);
            }}
          >
            {activePets.map((p) => (
              <option key={p.petId} value={p.petId}>
                {p.name}
              </option>
            ))}
            <option value={NEW_PET}>{t('wizard.targetNewPet')}</option>
          </Select>
        </div>
      )}

      <section className="imports-wizard__sources" aria-labelledby="imports-sources-title">
        <h2 id="imports-sources-title">{t('wizard.sources')}</h2>
        <div className="imports-wizard__buttons">
          <CameraOrFileButtons
            onFiles={(picked) => {
              void addFiles(picked);
            }}
            takePhotoLabel={t('wizard.takePhoto')}
            chooseFilesLabel={t('wizard.addFiles')}
            groupLabel={t('wizard.sources')}
            accept={ACCEPT}
            hint={t('wizard.filesHint')}
            disabled={locked}
          />
          <VaultSourcePicker
            selected={vault}
            onChange={setVault}
            preselectIds={preselectIds}
            maxSelectable={maxFiles - files.length}
            disabled={locked}
          />
        </div>

        <div role="alert">
          {refused.length > 0 ? (
            <Alert tone="warning" title={t('wizard.refused')}>
              <ul className="imports-wizard__refused">
                {refused.map((r, i) => (
                  <li key={`${r.name}-${String(i)}`}>
                    {t('wizard.refusedItem', {
                      name: r.name,
                      reason: t(r.reasonKey as 'limits.maxFiles', r.params ?? { max: 0 }),
                    })}
                  </li>
                ))}
              </ul>
            </Alert>
          ) : null}
        </div>

        <h3>{t('wizard.fileList')}</h3>
        {sourceCount === 0 ? (
          <p className={noSources ? 'imports-wizard__error' : undefined}>
            {noSources ? t('limits.noFiles') : t('wizard.fileListEmpty')}
          </p>
        ) : (
          <ul className="imports-wizard__files" aria-label={t('wizard.fileList')}>
            {files.map((f) => (
              <li key={f.key} className="imports-wizard__file">
                <span className="imports-wizard__name" translate="no">
                  {f.file.name}
                </span>
                <span className="imports-wizard__meta">
                  {f.pages === null
                    ? t('wizard.pagesUnknown')
                    : t('wizard.pages', { count: f.pages })}
                </span>
                <Button
                  variant="ghost"
                  disabled={locked}
                  aria-label={t('wizard.remove', { name: f.file.name })}
                  onClick={() => {
                    setFiles((c) => c.filter((x) => x.key !== f.key));
                    setRefused([]);
                  }}
                >
                  {t('wizard.remove', { name: '' }).trim()}
                </Button>
              </li>
            ))}
            {vault.map((d) => (
              <li key={d.docId} className="imports-wizard__file">
                <span className="imports-wizard__name" translate="no">
                  {d.title}
                </span>
                <span className="imports-wizard__meta">
                  {t('wizard.fromVaultTag')}, {t('wizard.pages', { count: d.pages })}
                </span>
                <Button
                  variant="ghost"
                  disabled={locked}
                  aria-label={t('wizard.remove', { name: d.title })}
                  onClick={() => {
                    setVault((c) => c.filter((x) => x.docId !== d.docId));
                  }}
                >
                  {t('wizard.remove', { name: '' }).trim()}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p className="imports-wizard__summary" role="status">
          {t('wizard.summary', {
            files: sourceCount,
            maxFiles,
            pages: pageCount,
            maxPages,
          })}
        </p>
      </section>

      {progressItems.length > 0 ? (
        <ProgressList
          label={t('wizard.fileList')}
          items={progressItems}
          announcement={t('wizard.uploadSummary', {
            done: uploadedCount,
            total: progressItems.length,
          })}
        />
      ) : null}

      <div role="status" aria-live="polite">
        {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}
        {busy ? <p>{t('wizard.keepAnalysis')}</p> : null}
      </div>
      {error ? <Alert tone="danger">{error}</Alert> : null}

      {gate.reason ? (
        <p id="imports-start-reason" className="imports-wizard__error">
          {gate.reason}
        </p>
      ) : null}
      <div className="imports-wizard__actions">
        <Button
          loading={busy}
          loadingLabel={t('wizard.submitting')}
          aria-disabled={offline.disabled || gate.block !== null || undefined}
          aria-describedby={gate.reason ? 'imports-start-reason' : undefined}
          onClick={() => {
            if (gate.block !== null) return;
            void offline.submit();
          }}
        >
          {error && started ? t('wizard.retryUpload') : t('wizard.submit')}
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => {
            void navigate('/app/imports');
          }}
        >
          {t('wizard.cancel')}
        </Button>
      </div>

      <Disc2Dialog
        open={disc2.open}
        {...(disc2.seq !== undefined ? { seq: disc2.seq } : {})}
        onCancel={() => {
          setDisc2({ open: false });
        }}
        onAcknowledged={() => {
          setDisc2({ open: false });
          void run();
        }}
      />
    </section>
  );
}
