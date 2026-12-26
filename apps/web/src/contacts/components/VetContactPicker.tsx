// Vet contact picker of the record forms [US-058] [FR-176] (CL-14, CL-15): choose a saved vet or clinic (emergency
// clinics first), or add one inline ("Add a vet"). The host copies the names into its text fields (`vetName`,
// `clinic`, `prescriber`) and sends `vetContactId`. A contact deleted since (not in the list) shows nothing.
import { useState, type KeyboardEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import {
  useContacts,
  useCreateContact,
  useIdempotencyKey,
  type ContactView,
} from '../../api/contacts.ts';
import { Button, Select, TextField } from '../../components/ui/index.ts';
import { contactName, sortContacts } from './contact-utils.ts';
import '../../styles/contacts.css';

export interface VetContactPickerProps {
  /** DOM id of the select (the form field id). */
  id: string;
  /** Selected contact id, '' for none. */
  value: string;
  /** Called with the chosen contact, or `null` when the choice is removed. */
  onChange: (contact: ContactView | null) => void;
  disabled?: boolean;
}

export function VetContactPicker({
  id,
  value,
  onChange,
  disabled = false,
}: VetContactPickerProps): ReactElement {
  const { t, i18n } = useTranslation('contacts');
  const contacts = useContacts();
  const create = useCreateContact();
  const key = useIdempotencyKey();
  const [adding, setAdding] = useState(false);
  const [clinicName, setClinicName] = useState('');
  const [vetName, setVetName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const items: ContactView[] = Array.isArray(contacts.data?.items) ? contacts.data.items : [];
  const sorted = sortContacts(items, i18n.language);
  const emergency = sorted.filter((c) => c.emergency);
  const others = sorted.filter((c) => !c.emergency);
  const known = items.some((c) => c.contactId === value);
  const option = (c: ContactView): ReactElement => (
    <option key={c.contactId} value={c.contactId}>
      {contactName(c, t('unnamed'))}
    </option>
  );

  const reset = (): void => {
    setAdding(false);
    setClinicName('');
    setVetName('');
    setError(null);
  };
  const save = (): void => {
    if (clinicName.trim() === '' && vetName.trim() === '') {
      setError(t('validation.nameRequired'));
      return;
    }
    setError(null);
    create.mutate(
      {
        body: {
          ...(clinicName.trim() ? { clinicName: clinicName.trim() } : {}),
          ...(vetName.trim() ? { vetName: vetName.trim() } : {}),
        },
        idempotencyKey: key.current(),
      },
      {
        onSuccess: (contact) => {
          key.renew();
          reset();
          onChange(contact);
        },
        onError: () => {
          setError(t('form.failed'));
        },
      },
    );
  };
  // The fields live inside the record form: Enter must save the contact, not submit the form.
  const onEnter = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save();
    }
  };

  return (
    <div className="contacts-picker">
      <Select
        id={id}
        label={t('picker.label')}
        disabled={disabled || contacts.isPending}
        value={known ? value : ''}
        onChange={(e) => {
          onChange(items.find((c) => c.contactId === e.target.value) ?? null);
        }}
      >
        <option value="">{contacts.isPending ? t('loading') : t('picker.none')}</option>
        {emergency.length > 0 ? (
          <optgroup label={t('emergency.list')}>{emergency.map(option)}</optgroup>
        ) : null}
        {others.map(option)}
      </Select>
      {contacts.isError ? (
        <p className="ui-field__hint" role="status">
          {t('error')}
        </p>
      ) : null}
      {adding ? (
        <div className="contacts-picker__add" role="group" aria-label={t('form.addTitle')}>
          <TextField
            label={t('field.clinicName')}
            maxLength={120}
            autoComplete="off"
            value={clinicName}
            onChange={(e) => {
              setClinicName(e.target.value);
            }}
            onKeyDown={onEnter}
          />
          <TextField
            label={t('field.vetName')}
            maxLength={120}
            autoComplete="off"
            value={vetName}
            onChange={(e) => {
              setVetName(e.target.value);
            }}
            onKeyDown={onEnter}
          />
          {error ? (
            <p className="ui-field__error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="contacts-picker__buttons">
            <Button
              type="button"
              loading={create.isPending}
              loadingLabel={t('form.saving')}
              onClick={save}
            >
              {t('form.save')}
            </Button>
            <Button type="button" variant="secondary" disabled={create.isPending} onClick={reset}>
              {t('form.cancel')}
            </Button>
          </div>
        </div>
      ) : disabled ? null : (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setAdding(true);
          }}
        >
          {t('add')}
        </Button>
      )}
    </div>
  );
}
