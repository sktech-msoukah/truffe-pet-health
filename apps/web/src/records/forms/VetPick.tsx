// Vet contact choice of the record forms [US-058] [FR-176]: picking a saved contact fills the text copies of the record
// (`vetName` and `clinic`, or `prescriber` for a medication) and sets `vetContactId`; removing the choice keeps the text.
import { type ReactElement } from 'react';
import { VetContactPicker } from '../../contacts/components/VetContactPicker.tsx';
import { fieldId, type FormValues } from './form-model.ts';

export interface VetPickProps {
  values: Pick<FormValues, 'vetContactId'>;
  change: (patch: Partial<FormValues>) => void;
  /** `prescriber` for a medication, vet and clinic otherwise. */
  target?: 'vet' | 'prescriber';
}

export function VetPick({ values, change, target = 'vet' }: VetPickProps): ReactElement {
  return (
    <VetContactPicker
      id={fieldId('vetContactId')}
      value={values.vetContactId}
      onChange={(contact) => {
        if (!contact) {
          change({ vetContactId: '' });
        } else if (target === 'prescriber') {
          change({
            vetContactId: contact.contactId,
            prescriber: contact.vetName ?? contact.clinicName ?? '',
          });
        } else {
          change({
            vetContactId: contact.contactId,
            vetName: contact.vetName ?? '',
            clinic: contact.clinicName ?? '',
          });
        }
      }}
    />
  );
}
