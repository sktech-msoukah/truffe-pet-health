// Upload dialog of the vault [US-042] [FR-114] [FR-115] [FR-119] [FR-120] [NFR-022] (CL-02, CL-03, CL-04, CL-08).
// Pick up to 10 files (limits checked before any request), one shared type / date / pets / notes, one title per file
// (proposed from the file name), quota pre-check from the usage, per-file progress, then the status polling
// ("Checking the file", "Still checking" after 3 minutes). Focus-trapped by the `Dialog`. Presigned URLs stay in memory.
//
// T020 reuses it for "Upload and link": `defaultPetIds` pre-selects the pet of the record, `onUploaded` gets the ids once
// the files are on S3 and `onAvailable` the ids that became `available` (the host links them). The component keeps
// polling after the dialog is closed (as long as the host stays mounted), so the host can still link them.
import { type DocType, DOC_TYPES } from '@truffe-pet-health/shared/documents/doc-types';
import {
  DOCUMENT_LIMITS,
  type DocumentDeclaredMime,
} from '@truffe-pet-health/shared/documents/limits';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../account/useUserFormat.ts';
import {
  documentErrorState,
  documentKeys,
  postToPresigned,
  useDocumentPolling,
  useIdempotencyKey,
  useRequestUploads,
  useStorageUsage,
  type PresignedPost,
} from '../api/documents.ts';
import { ApiClientError } from '../api/client.ts';
import { useActivePets } from '../api/pets.ts';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  FilePicker,
  FormErrorSummary,
  ProgressList,
  Select,
  TextField,
  UserText,
  type FormErrorItem,
  type ProgressItem,
} from '../components/ui/index.ts';
import { useIssueMessage } from '../reminders/useIssueMessage.ts';
import { bytesToMegabytes, checkFile, titleFromFileName, type FileIssue } from './uploadFiles.ts';
import '../styles/documents.css';

export interface UploadDialogProps {
  open: boolean;
  onClose: () => void;
  /** Pets selected when the dialog opens (the pet filter of the vault, the pet of a record). */
  defaultPetIds?: readonly string[];
  /** Type selected when the dialog opens. */
  defaultDocType?: DocType;
  /** Files already picked (for example dropped on the page). Checked like picked files. */
  initialFiles?: readonly File[];
  /** Replaces the heading ("Add documents"). */
  title?: ReactNode;
  /** Every file is on S3 (still to be checked): ids of the new documents, in the order of the files. */
  onUploaded?: (docIds: readonly string[]) => void;
  /**
   * The polling ended (every file settled, or the 3-minute budget ran out): ids of the documents that are `available`
   * and, second, the ids still being checked (called once per upload, also with an empty first list).
   */
  onAvailable?: (docIds: readonly string[], pendingIds: readonly string[]) => void;
}

interface Entry {
  id: string;
  file: File;
  mime: DocumentDeclaredMime;
  title: string;
}

type SendState = 'waiting' | 'uploading' | 'sent' | 'failed' | 'expired';

interface Row {
  docId?: string;
  upload?: PresignedPost;
  state: SendState;
  /** 0 to 1. */
  progress: number;
}

type Phase = 'form' | 'sending' | 'tracking';

const MAX_FILES = DOCUMENT_LIMITS.maxFilesPerUpload;
const FIELD = {
  files: 'documents-upload-files',
  docType: 'documents-upload-type',
  docDate: 'documents-upload-date',
  pets: 'documents-upload-pets',
  notes: 'documents-upload-notes',
} as const;

const isExpired = (post: PresignedPost): boolean => Date.parse(post.expiresAt) <= Date.now();

let counter = 0;
const nextEntryId = (): string => {
  counter += 1;
  return `f${String(counter)}`;
};

/**
 * Mounts a fresh dialog (empty form) every time it is opened; the state lives while it stays closed (polling). A
 * previous session that is still sending or tracking stays mounted (closed) until its batch is over, so reopening the
 * dialog neither aborts its uploads nor loses its linking [MINOR-7].
 */
export function UploadDialog(props: UploadDialogProps): ReactElement {
  const [sessions, setSessions] = useState<number[]>([0]);
  const [busyIds, setBusyIds] = useState<ReadonlySet<number>>(new Set());
  const [wasOpen, setWasOpen] = useState(props.open);
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) {
      setSessions((list) => [...list.filter((id) => busyIds.has(id)), (list.at(-1) ?? 0) + 1]);
    }
  }
  const current = sessions.at(-1) ?? 0;
  const setBusy = useCallback((id: number, busy: boolean) => {
    setBusyIds((set) => {
      if (set.has(id) === busy) return set;
      const next = new Set(set);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  return (
    <>
      {sessions
        .filter((id) => id === current || busyIds.has(id))
        .map((id) => (
          <UploadDialogBody
            key={id}
            {...props}
            open={props.open && id === current}
            sessionId={id}
            onBusyChange={setBusy}
          />
        ))}
    </>
  );
}

function UploadDialogBody({
  sessionId,
  onBusyChange,
  open,
  onClose,
  defaultPetIds = [],
  defaultDocType,
  initialFiles = [],
  title,
  onUploaded,
  onAvailable,
}: UploadDialogProps & {
  sessionId: number;
  onBusyChange: (sessionId: number, busy: boolean) => void;
}): ReactElement {
  const { t } = useTranslation(['documents', 'errors']);
  const issueMessage = useIssueMessage();
  const format = useUserFormat();
  const queryClient = useQueryClient();
  const pets = useActivePets();
  const usage = useStorageUsage();
  const requestUploads = useRequestUploads();
  const idempotency = useIdempotencyKey();
  const formId = useId();
  const trackRef = useRef<HTMLParagraphElement>(null);
  const today = useMemo(() => todayInZone(format.timeZone), [format.timeZone]);

  const megabytes = (bytes: number): string =>
    format.formatNumber(bytesToMegabytes(bytes), {
      style: 'unit',
      unit: 'megabyte',
      unitDisplay: 'short',
      maximumFractionDigits: 1,
    });
  const maxFileText = megabytes(DOCUMENT_LIMITS.maxFileBytes);

  // --- selection -----------------------------------------------------------
  const intake = (
    files: readonly File[],
    current: readonly Entry[],
  ): { entries: Entry[]; notices: string[] } => {
    const notices: string[] = [];
    const known = new Set(
      current.map((e) => `${e.file.name}|${String(e.file.size)}|${String(e.file.lastModified)}`),
    );
    const fresh = files.filter(
      (f) => !known.has(`${f.name}|${String(f.size)}|${String(f.lastModified)}`),
    );
    if (current.length + fresh.length > MAX_FILES) {
      // CL-02: the selection is refused as a whole, before any request.
      return { entries: [...current], notices: [t('limits.tooManyFiles', { max: MAX_FILES })] };
    }
    const entries = [...current];
    for (const file of fresh) {
      const check = checkFile(file);
      if (check.ok) {
        entries.push({
          id: nextEntryId(),
          file,
          mime: check.mime,
          title: titleFromFileName(file.name),
        });
      } else {
        notices.push(issueNotice(check.issue, file.name));
      }
    }
    return { entries, notices };
  };
  const issueNotice = (issue: FileIssue, name: string): string => {
    if (issue === 'empty_file') return t('limits.emptyFile', { name });
    if (issue === 'file_too_large') return t('limits.fileTooLarge', { name, max: maxFileText });
    return t('limits.unsupportedFormat', { name });
  };

  const [initial] = useState(() => intake(initialFiles, []));
  const [entries, setEntries] = useState<Entry[]>(initial.entries);
  const [notices, setNotices] = useState<string[]>(initial.notices);
  const [docType, setDocType] = useState<DocType | ''>(defaultDocType ?? '');
  const [docDate, setDocDate] = useState('');
  const [petIds, setPetIds] = useState<string[]>([...defaultPetIds]);
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [focusSignal, setFocusSignal] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);

  // --- sending and tracking ------------------------------------------------
  const [phase, setPhase] = useState<Phase>('form');
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [trackedIds, setTrackedIds] = useState<string[]>([]);
  const polling = useDocumentPolling(trackedIds, phase === 'tracking');
  const announced = useRef(false);
  // Every controller of this session (first send and each retry): all are aborted on unmount [MINOR-7].
  const aborts = useRef<Set<AbortController>>(new Set());
  const [batchOver, setBatchOver] = useState(true);
  const callbacks = useRef({ onUploaded, onAvailable });
  useEffect(() => {
    callbacks.current = { onUploaded, onAvailable };
  });

  useEffect(() => {
    const controllers = aborts.current;
    return () => {
      controllers.forEach((c) => {
        c.abort();
      });
      controllers.clear();
    };
  }, []);

  // The host keeps this session mounted while a batch is sending or being checked.
  const sessionBusy = phase === 'sending' || (phase === 'tracking' && !batchOver);
  useEffect(() => {
    onBusyChange(sessionId, sessionBusy);
  }, [onBusyChange, sessionId, sessionBusy]);
  useEffect(
    () => () => {
      onBusyChange(sessionId, false);
    },
    [onBusyChange, sessionId],
  );

  function touch(): void {
    idempotency.renew();
    setFormError(null);
  }

  function addFiles(files: File[]): void {
    const result = intake(files, entries);
    setEntries(result.entries);
    setNotices(result.notices);
    setErrors((e) => ({ ...e, files: '' }));
    touch();
  }

  function removeEntry(id: string): void {
    setEntries((list) => list.filter((e) => e.id !== id));
    touch();
  }

  function togglePet(petId: string): void {
    setPetIds((list) =>
      list.includes(petId) ? list.filter((p) => p !== petId) : [...list, petId],
    );
    touch();
  }

  // --- validation ----------------------------------------------------------
  function validate(): Record<string, string> {
    const next: Record<string, string> = {};
    if (entries.length === 0) next.files = t('upload.noFiles');
    for (const entry of entries) {
      const value = entry.title.trim();
      if (value === '') next[`title-${entry.id}`] = t('upload.titleRequired');
      else if (value.length > DOCUMENT_LIMITS.titleMax)
        next[`title-${entry.id}`] = issueMessage('too_long');
    }
    if (docType === '') next.docType = t('upload.typeRequired');
    if (docDate !== '') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(docDate)) next.docDate = issueMessage('invalid_date');
      else if (docDate < DOCUMENT_LIMITS.docDateMin) next.docDate = issueMessage('out_of_range');
      else if (docDate > today) next.docDate = issueMessage('date_in_future');
    }
    if (petIds.length > DOCUMENT_LIMITS.maxPetsPerDocument) {
      next.pets = t('upload.tooManyPets', { max: DOCUMENT_LIMITS.maxPetsPerDocument });
    }
    if (notes.length > DOCUMENT_LIMITS.notesMax) next.notes = issueMessage('too_long');
    return next;
  }

  function fieldIdOf(key: string): string {
    if (key.startsWith('title-')) return `${formId}-${key}`;
    return key === 'files' ? FIELD.files : FIELD[key as keyof typeof FIELD];
  }

  // --- submit --------------------------------------------------------------
  function failRequest(error: unknown): void {
    if (
      error instanceof ApiClientError &&
      error.code === 'LIMIT_REACHED' &&
      error.details?.limit === 'storage_quota'
    ) {
      const d = error.details;
      setFormError(
        t('upload.quotaRefused', {
          used: megabytes(Number(d.usedBytes)),
          quota: megabytes(Number(d.quotaBytes)),
          requested: megabytes(Number(d.requestedBytes)),
        }),
      );
      void queryClient.invalidateQueries({ queryKey: documentKeys.usage });
      return;
    }
    const state = documentErrorState(error);
    if (state.kind === 'read_only') setFormError(t('upload.petArchived'));
    else if (state.kind === 'rate_limited') setFormError(t('errors:rateLimited'));
    else if (state.kind === 'unavailable') setFormError(t('errors:serviceUnavailable'));
    else if (state.kind === 'validation' && state.issues.length > 0) {
      setFormError(issueMessage(state.issues[0]?.code ?? ''));
    } else setFormError(t('upload.requestFailed'));
  }

  function patchRow(id: string, patch: Partial<Row>): void {
    setRows((current) => {
      const row = current[id];
      return row ? { ...current, [id]: { ...row, ...patch } } : current;
    });
  }

  async function send(entry: Entry, upload: PresignedPost, signal: AbortSignal): Promise<boolean> {
    patchRow(entry.id, { state: 'uploading', progress: 0 });
    try {
      await postToPresigned(upload, entry.file, {
        signal,
        onProgress: (fraction) => {
          patchRow(entry.id, { progress: fraction });
        },
      });
      patchRow(entry.id, { state: 'sent', progress: 1 });
      return true;
    } catch {
      patchRow(entry.id, { state: 'failed' });
      return false;
    }
  }

  async function onSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (phase !== 'form') return;
    setFormError(null);
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setFocusSignal((n) => n + 1);
      return;
    }
    // Quota pre-check from the usage (CL-08): no request when it cannot fit.
    const total = entries.reduce((sum, e) => sum + e.file.size, 0);
    if (usage.data && usage.data.usedBytes + total > usage.data.quotaBytes) {
      setFormError(
        t('upload.quotaRefused', {
          used: megabytes(usage.data.usedBytes),
          quota: megabytes(usage.data.quotaBytes),
          requested: megabytes(total),
        }),
      );
      return;
    }
    setPhase('sending');
    setBatchOver(false);
    const controller = new AbortController();
    aborts.current.add(controller);
    let response;
    try {
      response = await requestUploads.mutateAsync({
        body: {
          files: entries.map((e) => ({
            mime: e.mime,
            sizeBytes: e.file.size,
            title: e.title.trim(),
            docType: docType as DocType,
            ...(docDate ? { docDate } : {}),
            petIds,
            ...(notes.trim() ? { notes: notes.trim() } : {}),
          })),
        },
        idempotencyKey: idempotency.current(),
      });
    } catch (error) {
      setPhase('form');
      failRequest(error);
      return;
    }
    idempotency.renew();
    const initialRows: Record<string, Row> = {};
    entries.forEach((entry, index) => {
      const doc = response.documents[index];
      initialRows[entry.id] = {
        ...(doc ? { docId: doc.docId } : {}),
        ...(doc?.upload ? { upload: doc.upload } : {}),
        // A replayed request already holds the file: nothing to send.
        state: doc?.upload ? 'waiting' : 'sent',
        progress: doc?.upload ? 0 : 1,
      };
    });
    setRows(initialRows);
    setPhase('tracking');
    const sentIds: string[] = [];
    await Promise.all(
      entries.map(async (entry) => {
        const row = initialRows[entry.id];
        if (!row?.docId) return;
        if (!row.upload || (await send(entry, row.upload, controller.signal)))
          sentIds.push(row.docId);
      }),
    );
    aborts.current.delete(controller);
    setTrackedIds(sentIds);
    announced.current = false;
    if (sentIds.length > 0) callbacks.current.onUploaded?.(sentIds);
    else setBatchOver(true);
  }

  async function retryFile(entry: Entry): Promise<void> {
    const row = rows[entry.id];
    if (!row?.upload || !row.docId) return;
    if (isExpired(row.upload)) {
      patchRow(entry.id, { state: 'expired' });
      return;
    }
    const controller = new AbortController();
    aborts.current.add(controller);
    const sent = await send(entry, row.upload, controller.signal);
    aborts.current.delete(controller);
    if (sent) {
      const docId = row.docId;
      setBatchOver(false);
      setTrackedIds((ids) => (ids.includes(docId) ? ids : [...ids, docId]));
      announced.current = false;
      callbacks.current.onUploaded?.([docId]);
    }
  }

  // Focus the status text when the upload starts (the form it replaces is gone).
  useEffect(() => {
    if (phase === 'tracking') trackRef.current?.focus();
  }, [phase]);

  // End of the polling: refresh the vault and tell the host which documents are ready.
  useEffect(() => {
    if (phase !== 'tracking' || !polling.ended || announced.current) return;
    announced.current = true;
    void queryClient.invalidateQueries({ queryKey: documentKeys.listAll });
    void queryClient.invalidateQueries({ queryKey: documentKeys.usage });
    const ready = trackedIds.filter((id) => polling.byId.get(id)?.status === 'available');
    callbacks.current.onAvailable?.(ready, polling.pendingIds);
    setBatchOver(true);
  }, [phase, polling.ended, polling.byId, polling.pendingIds, trackedIds, queryClient]);

  // --- view model ----------------------------------------------------------
  const items: ProgressItem[] = entries.map((entry) => {
    const row = rows[entry.id];
    const base = { id: entry.id, name: entry.file.name };
    if (!row) return { ...base, status: 'pending', statusLabel: t('upload.uploading') };
    if (row.state === 'failed' || row.state === 'expired') {
      return {
        ...base,
        status: 'error',
        statusLabel: t('upload.sendFailed'),
        error:
          row.state === 'expired'
            ? t('upload.requestFailed')
            : t('upload.failed', { name: entry.file.name }),
      };
    }
    if (row.state === 'waiting' || row.state === 'uploading') {
      return {
        ...base,
        status: 'uploading',
        statusLabel: t('upload.uploading'),
        progress: Math.round(row.progress * 100),
      };
    }
    const doc = row.docId ? polling.byId.get(row.docId) : undefined;
    if (doc?.status === 'available')
      return { ...base, status: 'done', statusLabel: t('status.available') };
    if (doc?.status === 'rejected') {
      return {
        ...base,
        status: 'error',
        statusLabel: t('status.rejected'),
        error: doc.reason ? t(`reason.${doc.reason}`) : t('status.rejected'),
      };
    }
    return { ...base, status: 'checking', statusLabel: t('status.processing') };
  });
  const finished = items.filter((i) => i.status === 'done' || i.status === 'error').length;
  const failedEntries = entries.filter((entry) => {
    const row = rows[entry.id];
    if (!row) return false;
    if (row.state === 'failed' || row.state === 'expired') return true;
    return row.docId ? polling.byId.get(row.docId)?.status === 'rejected' : false;
  });
  const allReady = items.length > 0 && items.every((i) => i.status === 'done');
  const sendRetryable = entries.filter((entry) => rows[entry.id]?.state === 'failed');

  function uploadAgain(): void {
    // Only the files that did not make it go back to the form, with a fresh submission.
    const keep = new Set(failedEntries.map((e) => e.id));
    setEntries((list) => list.filter((e) => keep.has(e.id)));
    setRows({});
    setTrackedIds([]);
    setPhase('form');
    setErrors({});
    idempotency.renew();
  }

  const summary: FormErrorItem[] = Object.entries(errors)
    .filter(([, message]) => message !== '')
    .map(([key, message]) => ({ fieldId: fieldIdOf(key), message }));
  const busy = phase === 'sending';
  const petItems = pets.data?.items ?? [];
  const limitsHint = [
    t('limits.maxFileSize', { max: maxFileText }),
    t('limits.maxFiles', { max: MAX_FILES }),
    t('limits.maxPages'),
    t('limits.formats'),
  ].join(' · ');

  const actions =
    phase === 'form' ? (
      <>
        <Button variant="secondary" onClick={onClose}>
          {t('upload.cancel')}
        </Button>
        <Button type="submit" form={formId}>
          {t('upload.submit')}
        </Button>
      </>
    ) : (
      <>
        {phase === 'tracking' && failedEntries.length > 0 ? (
          <Button variant="secondary" onClick={uploadAgain}>
            {t('upload.again')}
          </Button>
        ) : null}
        <Button
          variant={failedEntries.length > 0 ? 'ghost' : 'primary'}
          loading={busy}
          loadingLabel={t('upload.submitting')}
          onClick={onClose}
        >
          {t('upload.close')}
        </Button>
      </>
    );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      title={title ?? t('upload.title')}
      className="documents-upload"
      actions={actions}
    >
      {phase === 'form' ? (
        <form
          id={formId}
          className="documents-upload__form"
          noValidate
          onSubmit={(e) => void onSubmit(e)}
        >
          <FormErrorSummary
            title={t('errors:validation')}
            errors={summary}
            focusSignal={focusSignal}
          />
          {formError ? <Alert tone="danger">{formError}</Alert> : null}
          {usage.data && usage.data.usedBytes >= usage.data.quotaBytes ? (
            <Alert tone="warning">{t('usage.full')}</Alert>
          ) : null}

          <div className="documents-upload__files" id={FIELD.files} tabIndex={-1}>
            <FilePicker
              groupLabel={t('upload.files')}
              chooseFilesLabel={t('upload.chooseFiles')}
              dropLabel={t('upload.dropHint')}
              accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf,.heic,.heif"
              multiple
              hint={limitsHint}
              onFiles={addFiles}
            />
            {errors.files ? <p className="ui-field__error">{errors.files}</p> : null}
            {notices.length > 0 ? (
              <div role="alert" className="documents-upload__notices">
                {notices.map((text) => (
                  <p key={text}>{text}</p>
                ))}
              </div>
            ) : null}
          </div>

          {entries.length > 0 ? (
            <>
              <p className="documents-upload__count" role="status">
                {t('upload.selected', { count: entries.length })}
              </p>
              <ul className="documents-upload__entries">
                {entries.map((entry) => (
                  <li key={entry.id} className="documents-upload__entry">
                    <TextField
                      id={`${formId}-title-${entry.id}`}
                      label={
                        <>
                          {t('upload.fileTitle')}
                          <span className="visually-hidden"> ({entry.file.name})</span>
                        </>
                      }
                      hint={<UserText>{entry.file.name}</UserText>}
                      value={entry.title}
                      maxLength={DOCUMENT_LIMITS.titleMax + 20}
                      error={errors[`title-${entry.id}`]}
                      onChange={(e) => {
                        const value = e.target.value;
                        setEntries((list) =>
                          list.map((x) => (x.id === entry.id ? { ...x, title: value } : x)),
                        );
                        touch();
                      }}
                    />
                    <Button
                      variant="ghost"
                      onClick={() => {
                        removeEntry(entry.id);
                      }}
                    >
                      {t('upload.removeFile', { name: entry.file.name })}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}

          <Select
            id={FIELD.docType}
            label={t('upload.docType')}
            requiredMarker="*"
            value={docType}
            error={errors.docType}
            onChange={(e) => {
              setDocType(e.target.value as DocType | '');
              touch();
            }}
          >
            <option value="">{t('upload.chooseType')}</option>
            {DOC_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`type.${type}`)}
              </option>
            ))}
          </Select>

          <TextField
            id={FIELD.docDate}
            type="date"
            label={t('upload.docDate')}
            value={docDate}
            min={DOCUMENT_LIMITS.docDateMin}
            max={today}
            error={errors.docDate}
            onChange={(e) => {
              setDocDate(e.target.value);
              touch();
            }}
          />

          <fieldset className="documents-upload__pets" id={FIELD.pets} tabIndex={-1}>
            <legend>{t('upload.pets')}</legend>
            <p className="ui-field__hint">{t('upload.petsHint')}</p>
            {petItems.map((pet) => (
              <Checkbox
                key={pet.petId}
                label={<UserText>{pet.name}</UserText>}
                checked={petIds.includes(pet.petId)}
                onChange={() => {
                  togglePet(pet.petId);
                }}
              />
            ))}
            {errors.pets ? <p className="ui-field__error">{errors.pets}</p> : null}
          </fieldset>

          <div className="ui-field">
            <label htmlFor={FIELD.notes} className="ui-field__label">
              {t('upload.notes')}
            </label>
            <textarea
              id={FIELD.notes}
              className="ui-input documents-upload__notes"
              maxLength={DOCUMENT_LIMITS.notesMax}
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
                touch();
              }}
            />
            {errors.notes ? <p className="ui-field__error">{errors.notes}</p> : null}
          </div>
        </form>
      ) : (
        <div className="documents-upload__tracking">
          <p ref={trackRef} tabIndex={-1} className="documents-upload__summary">
            {t('upload.checkingNote')}
          </p>
          <ProgressList
            label={t('upload.files')}
            items={items}
            announcement={t('upload.announce', { done: finished, total: items.length })}
          />
          {sendRetryable.map((entry) => (
            <Button key={entry.id} variant="secondary" onClick={() => void retryFile(entry)}>
              {t('upload.retryFile')} <span className="visually-hidden">({entry.file.name})</span>
            </Button>
          ))}
          {polling.timedOut ? <Alert tone="info">{t('stillChecking')}</Alert> : null}
          {polling.isError && !polling.timedOut ? <Alert tone="warning">{t('error')}</Alert> : null}
          {allReady ? (
            <Alert tone="success">{t('upload.done', { count: items.length })}</Alert>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
