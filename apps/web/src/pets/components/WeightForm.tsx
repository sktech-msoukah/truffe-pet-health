// Weight form [US-023] [FR-059] [NFR-023]: locale decimal input (23,4 or 23.4), inline errors for range,
// decimals and future date, validated with the shared limits; one Idempotency-Key per submission.
import {
  hasAtMostOneDecimal,
  type WeightEntry,
  type WeightInput,
} from '@truffe-pet-health/shared/api/pets';
import { isAfterToday, isValidLocalDate } from '@truffe-pet-health/shared/pets/dates';
import { PETS_FIELD_LIMITS } from '@truffe-pet-health/shared/pets/limits';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, TextField } from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { OfflineNote } from './OfflineNote.tsx';

export interface WeightFormProps {
  initial?: WeightEntry;
  /** Today in the owner's zone (YYYY-MM-DD). */
  today: string;
  /** Decimal separator of the UI language, for the hint. */
  separator: string;
  busy: boolean;
  /** Server-side failure message, already translated. */
  serverError?: string | undefined;
  onSubmit: (input: WeightInput) => void;
  onCancel: () => void;
}

type KgError = 'required' | 'invalid' | 'range' | 'oneDecimal';

/** Parses `23,4` / `23.4` (one separator, digits only). */
export function parseKgInput(raw: string): { value?: number; error?: KgError } {
  const text = raw.trim().replace(',', '.');
  if (text === '') return { error: 'required' };
  if (!/^\d+(\.\d+)?$/.test(text)) return { error: 'invalid' };
  const value = Number(text);
  if (value < PETS_FIELD_LIMITS.weightMinKg || value > PETS_FIELD_LIMITS.weightMaxKg)
    return { error: 'range' };
  if (!hasAtMostOneDecimal(value)) return { error: 'oneDecimal' };
  return { value };
}

export function WeightForm({
  initial,
  today,
  separator,
  busy,
  serverError,
  onSubmit,
  onCancel,
}: WeightFormProps): ReactElement {
  const { t } = useTranslation('pets');
  const [date, setDate] = useState(initial?.date ?? today);
  const [kg, setKg] = useState(initial ? String(initial.kg).replace('.', separator) : '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [errors, setErrors] = useState<{ date?: string; kg?: string; note?: string }>({});

  function validateAndSend(): void {
    const next: typeof errors = {};
    if (!isValidLocalDate(date)) next.date = t('validation.dateInvalid');
    else if (isAfterToday(date, today)) next.date = t('validation.dateInFuture');
    const parsed = parseKgInput(kg);
    if (parsed.error === 'required') next.kg = t('validation.required');
    else if (parsed.error === 'invalid') next.kg = t('validation.kgInvalid');
    else if (parsed.error === 'range') next.kg = t('validation.kgRange');
    else if (parsed.error === 'oneDecimal') next.kg = t('validation.kgOneDecimal');
    if (note.length > PETS_FIELD_LIMITS.weightNoteMax) {
      next.note = t('validation.tooLong', { max: PETS_FIELD_LIMITS.weightNoteMax });
    }
    setErrors(next);
    if (Object.keys(next).length > 0 || parsed.value === undefined) return;
    onSubmit({ date, kg: parsed.value, note: note.trim() === '' ? null : note.trim() });
  }

  const offline = useOfflineAwareSubmit(validateAndSend);
  function submit(event: FormEvent): void {
    event.preventDefault();
    void offline.submit();
  }

  return (
    <form noValidate onSubmit={submit} aria-busy={busy || undefined}>
      <TextField
        type="date"
        label={t('weight.form.date')}
        hint={t('weight.form.dateHint')}
        value={date}
        max={today}
        error={errors.date}
        onChange={(e) => {
          setDate(e.target.value);
        }}
      />
      <TextField
        type="text"
        inputMode="decimal"
        autoComplete="off"
        label={t('weight.form.kg')}
        hint={t('weight.form.kgHint', { separator })}
        value={kg}
        error={errors.kg}
        onChange={(e) => {
          setKg(e.target.value);
        }}
      />
      <TextField
        type="text"
        label={t('weight.form.note')}
        hint={t('weight.form.noteHint')}
        value={note}
        error={errors.note}
        onChange={(e) => {
          setNote(e.target.value);
        }}
      />
      <OfflineNote offline={offline.offline} />
      {serverError ? <p role="alert">{serverError}</p> : null}
      <div className="ui-dialog__actions">
        <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>
          {t('weight.form.cancel')}
        </Button>
        <Button
          type="submit"
          disabled={offline.disabled}
          loading={busy}
          loadingLabel={t('weight.form.saving')}
        >
          {t('weight.form.save')}
        </Button>
      </div>
    </form>
  );
}
