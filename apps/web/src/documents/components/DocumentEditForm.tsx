// Metadata edit of a document [US-043] [FR-115] [FR-213] (CL-03, CL-12, CL-26): title, type, date, pets (with the
// unlink warning) and notes. The patch carries only the changed fields and `If-Match` (document version); a 409 opens
// the 005 `ConflictDialog` ("Reload" / "Overwrite"). The form keeps the draft until the user chooses.
import { DocumentDateSchema } from '@truffe-pet-health/shared/api/documents';
import { DOC_TYPES, type DocType } from '@truffe-pet-health/shared/documents/doc-types';
import { DOCUMENT_LIMITS } from '@truffe-pet-health/shared/documents/limits';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { DocumentViewSchema } from '@truffe-pet-health/shared/api/documents';
import { useId, useMemo, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../../account/useUserFormat.ts';
import {
  documentErrorState,
  useUpdateDocument,
  type DocumentPatchBody,
  type DocumentView,
} from '../../api/documents.ts';
import { useActivePets } from '../../api/pets.ts';
import { Alert, Button, Checkbox, Select, TextField, UserText } from '../../components/ui/index.ts';
import { ConflictDialog } from '../../records/components/ConflictDialog.tsx';
import { useIssueMessage } from '../../reminders/useIssueMessage.ts';
import '../../styles/documents.css';

export interface DocumentEditFormProps {
  doc: DocumentView;
  /** The form is finished (saved, reloaded or cancelled). */
  onDone: (outcome: 'saved' | 'reload' | 'cancel') => void;
}

type Field = 'title' | 'docType' | 'docDate' | 'petIds' | 'notes';
const KEYS: readonly Field[] = ['title', 'docType', 'docDate', 'petIds', 'notes'];

interface Conflict {
  patch: DocumentPatchBody;
  current: DocumentView | undefined;
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x) => b.includes(x));

export function DocumentEditForm({ doc, onDone }: DocumentEditFormProps): ReactElement {
  const { t } = useTranslation('documents');
  const format = useUserFormat();
  const issueMessage = useIssueMessage();
  const formId = useId();
  const pets = useActivePets();
  const update = useUpdateDocument();
  const today = useMemo(() => todayInZone(format.timeZone), [format.timeZone]);

  const [title, setTitle] = useState(doc.title);
  const [docType, setDocType] = useState<DocType>(doc.docType);
  const [docDate, setDocDate] = useState(doc.docDate ?? '');
  const [petIds, setPetIds] = useState<string[]>([...doc.petIds]);
  const [notes, setNotes] = useState(doc.notes ?? '');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);

  const ids = {
    title: `${formId}-title`,
    docType: `${formId}-type`,
    docDate: `${formId}-date`,
    petIds: `${formId}-pets`,
    notes: `${formId}-notes`,
  } as const;

  const petItems = useMemo(() => pets.data?.items ?? [], [pets.data]);
  const petNames = useMemo(() => new Map(petItems.map((p) => [p.petId, p.name])), [petItems]);

  const removed = doc.petIds.filter((id) => !petIds.includes(id));
  const unlinkCount = doc.linkedRecords.filter((r) => removed.includes(r.petId)).length;

  function buildPatch(): DocumentPatchBody {
    const patch: DocumentPatchBody = {};
    if (title.trim() !== doc.title) patch.title = title.trim();
    if (docType !== doc.docType) patch.docType = docType;
    if (docDate !== (doc.docDate ?? '')) patch.docDate = docDate === '' ? null : docDate;
    if (!sameSet(petIds, doc.petIds)) patch.petIds = petIds;
    if (notes.trim() !== (doc.notes ?? '')) patch.notes = notes.trim() === '' ? null : notes.trim();
    return patch;
  }

  function validate(): Partial<Record<Field, string>> {
    const next: Partial<Record<Field, string>> = {};
    const value = title.trim();
    if (value === '') next.title = t('upload.titleRequired');
    else if (value.length > DOCUMENT_LIMITS.titleMax) next.title = issueMessage('too_long');
    if (docDate !== '') {
      const parsed = DocumentDateSchema.safeParse(docDate);
      if (!parsed.success) {
        next.docDate = issueMessage(
          docDate < DOCUMENT_LIMITS.docDateMin && /^\d{4}-\d{2}-\d{2}$/.test(docDate)
            ? 'out_of_range'
            : 'invalid_date',
        );
      } else if (docDate > today) next.docDate = issueMessage('date_in_future');
    }
    if (petIds.length > DOCUMENT_LIMITS.maxPetsPerDocument) {
      next.petIds = t('upload.tooManyPets', { max: DOCUMENT_LIMITS.maxPetsPerDocument });
    }
    if (notes.length > DOCUMENT_LIMITS.notesMax) next.notes = issueMessage('too_long');
    return next;
  }

  function send(patch: DocumentPatchBody, version: number): void {
    setFormError(null);
    update.mutate(
      { docId: doc.docId, version, patch },
      {
        onSuccess: () => {
          setConflict(null);
          onDone('saved');
        },
        onError: (error) => {
          const state = documentErrorState(error);
          if (state.kind === 'version_conflict') {
            const parsed = DocumentViewSchema.safeParse(state.current);
            setConflict({ patch, current: parsed.success ? parsed.data : undefined });
          } else if (state.kind === 'validation') {
            const mapped: Partial<Record<Field, string>> = {};
            for (const issue of state.issues) {
              const key = issue.path.split(/[.[]/)[0] as Field;
              if (KEYS.includes(key)) mapped[key] = issueMessage(issue.code);
            }
            setConflict(null);
            if (Object.keys(mapped).length > 0) setErrors(mapped);
            else setFormError(t('edit.failed'));
          } else {
            setConflict(null);
            setFormError(t('edit.failed'));
          }
        },
      },
    );
  }

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    const found = validate();
    setErrors(found);
    const first = KEYS.find((k) => found[k] !== undefined);
    if (first) {
      document.getElementById(ids[first])?.focus();
      return;
    }
    const patch = buildPatch();
    if (Object.keys(patch).length === 0) {
      onDone('cancel');
      return;
    }
    send(patch, doc.version);
  }

  // Display texts of the conflict table (types and pets by name, dates formatted).
  function shown(source: Partial<DocumentView>, keys: readonly string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      if (key === 'docType') out[key] = source.docType ? t(`type.${source.docType}`) : '';
      else if (key === 'docDate')
        out[key] = source.docDate ? format.formatDate(source.docDate) : '';
      else if (key === 'petIds')
        out[key] = (source.petIds ?? []).map((id) => petNames.get(id) ?? '').filter(Boolean);
      else if (key === 'title') out[key] = source.title ?? '';
      else if (key === 'notes') out[key] = source.notes ?? '';
    }
    return out;
  }
  function mineShown(patch: DocumentPatchBody): Record<string, unknown> {
    const keys = Object.keys(patch);
    return shown(
      {
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.docType === undefined ? {} : { docType: patch.docType }),
        ...(patch.docDate ? { docDate: patch.docDate } : {}),
        ...(patch.petIds === undefined ? {} : { petIds: patch.petIds }),
        ...(patch.notes ? { notes: patch.notes } : {}),
      },
      keys,
    );
  }

  const latest = conflict?.current ?? doc;

  return (
    <form
      className="documents-edit"
      noValidate
      aria-labelledby={`${formId}-heading`}
      onSubmit={onSubmit}
    >
      <h2 id={`${formId}-heading`}>{t('edit.title')}</h2>
      {formError ? <Alert tone="danger">{formError}</Alert> : null}

      <TextField
        id={ids.title}
        label={t('edit.field.title')}
        requiredMarker="*"
        value={title}
        maxLength={DOCUMENT_LIMITS.titleMax}
        error={errors.title}
        onChange={(e) => {
          setTitle(e.target.value);
        }}
      />
      <Select
        id={ids.docType}
        label={t('edit.field.docType')}
        requiredMarker="*"
        value={docType}
        error={errors.docType}
        onChange={(e) => {
          setDocType(e.target.value as DocType);
        }}
      >
        {DOC_TYPES.map((type) => (
          <option key={type} value={type}>
            {t(`type.${type}`)}
          </option>
        ))}
      </Select>
      <TextField
        id={ids.docDate}
        type="date"
        label={t('edit.field.docDate')}
        value={docDate}
        min={DOCUMENT_LIMITS.docDateMin}
        max={today}
        error={errors.docDate}
        onChange={(e) => {
          setDocDate(e.target.value);
        }}
      />
      <fieldset className="documents-upload__pets" id={ids.petIds} tabIndex={-1}>
        <legend>{t('edit.field.petIds')}</legend>
        <p className="ui-field__hint">{t('upload.petsHint')}</p>
        {petItems.map((pet) => (
          <Checkbox
            key={pet.petId}
            label={<UserText>{pet.name}</UserText>}
            checked={petIds.includes(pet.petId)}
            onChange={() => {
              setPetIds((list) =>
                list.includes(pet.petId)
                  ? list.filter((p) => p !== pet.petId)
                  : [...list, pet.petId],
              );
            }}
          />
        ))}
        {errors.petIds ? <p className="ui-field__error">{errors.petIds}</p> : null}
        <div aria-live="polite">
          {unlinkCount > 0 ? (
            <Alert tone="warning">{t('edit.unlinkWarning', { count: unlinkCount })}</Alert>
          ) : null}
        </div>
      </fieldset>
      <div className="ui-field">
        <label htmlFor={ids.notes} className="ui-field__label">
          {t('edit.field.notes')}
        </label>
        <textarea
          id={ids.notes}
          className="ui-input documents-upload__notes"
          maxLength={DOCUMENT_LIMITS.notesMax}
          value={notes}
          aria-invalid={errors.notes ? true : undefined}
          aria-describedby={errors.notes ? `${ids.notes}-error` : undefined}
          onChange={(e) => {
            setNotes(e.target.value);
          }}
        />
        {errors.notes ? (
          <p id={`${ids.notes}-error`} className="ui-field__error">
            {errors.notes}
          </p>
        ) : null}
      </div>

      <div className="documents-edit__actions">
        <Button
          type="submit"
          loading={update.isPending && conflict === null}
          loadingLabel={t('edit.saving')}
        >
          {t('edit.save')}
        </Button>
        <Button
          variant="secondary"
          disabled={update.isPending}
          onClick={() => {
            onDone('cancel');
          }}
        >
          {t('edit.cancel')}
        </Button>
      </div>

      <ConflictDialog
        open={conflict !== null}
        mine={conflict ? mineShown(conflict.patch) : {}}
        current={conflict ? shown(latest, Object.keys(conflict.patch)) : {}}
        fieldLabel={(key) => t(`edit.field.${key as Field}`)}
        busy={update.isPending}
        onReload={() => {
          setConflict(null);
          onDone('reload');
        }}
        onOverwrite={() => {
          if (conflict) send(conflict.patch, latest.version);
        }}
      />
    </form>
  );
}
