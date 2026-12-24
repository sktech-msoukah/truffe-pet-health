// Passport section of PetFormPage [US-021] [FR-050]: number, issue date, vet, country, and the model derived
// live from the issue date, with the "older or unknown model" override and the provisional-rule note.
import { PETS_RULE_PARAMS } from '@truffe-pet-health/shared/pets/rule-params';
import { deriveModel } from '@truffe-pet-health/shared/pets/passport';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox, TextField } from '../../components/ui/index.ts';
import { FIELD_IDS, type FormValues } from './pet-form-model.ts';

export interface PassportFieldsProps {
  values: FormValues;
  errors: Partial<Record<string, string>>;
  onChange: (patch: Partial<FormValues>) => void;
  disabled?: boolean;
}

export function PassportFields({
  values,
  errors,
  onChange,
  disabled = false,
}: PassportFieldsProps): ReactElement {
  const { t } = useTranslation('pets');
  const model = values.ppOlder
    ? 'older-unknown'
    : deriveModel(values.ppIssueDate === '' ? null : values.ppIssueDate);
  return (
    <fieldset className="pets-form__section" disabled={disabled}>
      <legend className="pets-form__legend">{t('form.sections.passport')}</legend>
      <Checkbox
        label={t('passport.add')}
        checked={values.hasPassport}
        onChange={(e) => {
          onChange({ hasPassport: e.target.checked });
        }}
      />
      {values.hasPassport ? (
        <>
          <TextField
            id={FIELD_IDS.ppNumber}
            label={t('passport.number')}
            required
            requiredMarker="*"
            autoComplete="off"
            value={values.ppNumber}
            error={errors.ppNumber}
            onChange={(e) => {
              onChange({ ppNumber: e.target.value });
            }}
          />
          <TextField
            id={FIELD_IDS.ppIssueDate}
            type="date"
            label={t('passport.issueDate')}
            value={values.ppIssueDate}
            error={errors.ppIssueDate}
            onChange={(e) => {
              onChange({ ppIssueDate: e.target.value });
            }}
          />
          <TextField
            id={FIELD_IDS.ppVet}
            label={t('passport.issuingVet')}
            autoComplete="off"
            value={values.ppVet}
            error={errors.ppVet}
            onChange={(e) => {
              onChange({ ppVet: e.target.value });
            }}
          />
          <TextField
            id={FIELD_IDS.ppCountry}
            label={t('passport.country')}
            hint={t('passport.countryHint')}
            autoComplete="off"
            maxLength={2}
            spellCheck={false}
            value={values.ppCountry}
            error={errors.ppCountry}
            onChange={(e) => {
              onChange({ ppCountry: e.target.value.toUpperCase() });
            }}
          />
          <div className="pets-form__live" role="status" data-testid="passport-model">
            <p>
              <strong>
                {values.ppOlder ? t('passport.modelOverride') : t('passport.modelDerived')}
              </strong>
              {': '}
              {t(`passport.models.${model}`)}
            </p>
          </div>
          <Checkbox
            label={t('passport.models.older-unknown')}
            hint={t('passport.modelOverrideHint')}
            checked={values.ppOlder}
            onChange={(e) => {
              onChange({ ppOlder: e.target.checked });
            }}
          />
          {PETS_RULE_PARAMS.provisional ? (
            <p className="ui-field__hint">{t('passport.ruleNote')}</p>
          ) : null}
        </>
      ) : null}
    </fieldset>
  );
}
