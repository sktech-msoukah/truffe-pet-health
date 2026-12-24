// Identification section of PetFormPage [US-020] [FR-049] [FR-052]: type, number, date, location, tattoo
// legibility, live tattoo EU status, and the ISO / duplicate warnings coming from the check route.
import { tattooEuStatus } from '@truffe-pet-health/shared/pets/identification';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox, Select, TextField } from '../../components/ui/index.ts';
import { FIELD_IDS, type FormValues } from './pet-form-model.ts';

export interface IdentificationWarnings {
  checking: boolean;
  failed: boolean;
  notIso: boolean;
  /** Names of the other pets with the same number. */
  duplicates: string[];
}

export interface IdentificationFieldsProps {
  values: FormValues;
  errors: Partial<Record<string, string>>;
  onChange: (patch: Partial<FormValues>) => void;
  /** Called when the number field loses focus (live check). */
  onNumberBlur: () => void;
  warnings: IdentificationWarnings;
  disabled?: boolean;
}

const STATUS_KEY = {
  accepted: 'accepted',
  accepted_if_legible: 'acceptedIfLegible',
  not_accepted: 'notAccepted',
  date_needed: 'dateNeeded',
} as const;

export function IdentificationFields({
  values,
  errors,
  onChange,
  onNumberBlur,
  warnings,
  disabled = false,
}: IdentificationFieldsProps): ReactElement {
  const { t } = useTranslation('pets');
  const hasType = values.idType !== '';
  const tattoo = values.idType === 'tattoo';
  const status = tattoo
    ? tattooEuStatus(values.idDate === '' ? null : values.idDate, values.idLegible)
    : null;
  return (
    <fieldset className="pets-form__section" disabled={disabled}>
      <legend className="pets-form__legend">{t('form.sections.identification')}</legend>
      <Select
        id={FIELD_IDS.idType}
        label={t('identification.type')}
        value={values.idType}
        error={errors.idType}
        onChange={(e) => {
          onChange({ idType: e.target.value });
        }}
      >
        <option value="">{t('identification.none')}</option>
        <option value="microchip">{t('identification.microchip')}</option>
        <option value="tattoo">{t('identification.tattoo')}</option>
      </Select>
      {hasType ? (
        <>
          <TextField
            id={FIELD_IDS.idNumber}
            label={t('identification.number')}
            hint={t('identification.numberHint')}
            required
            requiredMarker="*"
            autoComplete="off"
            inputMode={tattoo ? 'text' : 'numeric'}
            spellCheck={false}
            value={values.idNumber}
            error={errors.idNumber}
            onChange={(e) => {
              onChange({ idNumber: e.target.value });
            }}
            onBlur={onNumberBlur}
          />
          <div className="pets-form__live" role="status" data-testid="identification-warnings">
            {warnings.checking ? <p>{t('identification.warnings.checking')}</p> : null}
            {warnings.failed ? <p>{t('identification.warnings.checkFailed')}</p> : null}
            {warnings.notIso && !warnings.checking ? (
              <p>{t('identification.warnings.notIso')}</p>
            ) : null}
            {warnings.duplicates.length > 0 && !warnings.checking ? (
              <p>
                {t('identification.warnings.duplicate', { names: warnings.duplicates.join(', ') })}
              </p>
            ) : null}
          </div>
          <TextField
            id={FIELD_IDS.idDate}
            type="date"
            label={t('identification.date')}
            value={values.idDate}
            error={errors.idDate}
            onChange={(e) => {
              onChange({ idDate: e.target.value });
            }}
          />
          <TextField
            id={FIELD_IDS.idLocation}
            label={t('identification.location')}
            autoComplete="off"
            value={values.idLocation}
            error={errors.idLocation}
            onChange={(e) => {
              onChange({ idLocation: e.target.value });
            }}
          />
          {tattoo ? (
            <>
              <Checkbox
                label={t('identification.legible')}
                checked={values.idLegible}
                onChange={(e) => {
                  onChange({ idLegible: e.target.checked });
                }}
              />
              <div className="pets-form__live" role="status">
                {status ? <p>{t(`identification.tattooStatus.${STATUS_KEY[status]}`)}</p> : null}
              </div>
            </>
          ) : null}
        </>
      ) : null}
    </fieldset>
  );
}
