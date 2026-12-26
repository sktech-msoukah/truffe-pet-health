// Vaccination fields [US-024] [US-025] [FR-062] [FR-063] [FR-064] (CL-03, CL-04): species valence list, validity,
// rabies classification (provisional; empty lets Truffe compute it) and the booster proposal.
import { valencesForSpecies } from '@truffe-pet-health/shared/records/valences';
import { type Species } from '@truffe-pet-health/shared/pets/species';
import { type ReactElement } from 'react';
import { Checkbox, Select, TextField } from '../../components/ui/index.ts';
import { fieldId } from './form-model.ts';
import { BoosterProposal } from './BoosterProposal.tsx';
import { type SectionProps } from './section.ts';
import { useT } from './useT.ts';
import { VetPick } from './VetPick.tsx';

const RABIES_VALUES = ['primary_single', 'primary_dose_1', 'primary_dose_2', 'booster'] as const;

export interface VaccinationFieldsProps extends SectionProps {
  species: Species;
  hideSeries: boolean;
}

export function VaccinationFields(props: VaccinationFieldsProps): ReactElement {
  const { values, errors, change, species, hideSeries, editing } = props;
  const t = useT();
  const valences = valencesForSpecies(species);
  const rabies = values.valences.includes('rabies');
  return (
    <>
      <fieldset className="record-form__section">
        <legend className="record-form__legend">{t('records:form.vaccination.valences')}</legend>
        <p className="ui-field__hint record-form__hint">
          {t('records:form.vaccination.valencesHint')}
        </p>
        <div className="record-form__checks">
          {valences.map((code, index) => (
            <Checkbox
              key={code}
              id={index === 0 ? fieldId('valences') : `${fieldId('valences')}-${code}`}
              label={t(`records:valence.${code}`)}
              checked={values.valences.includes(code)}
              {...(index === 0 && errors.valences ? { error: errors.valences } : {})}
              onChange={(e) => {
                change({
                  valences: valences.filter((v) =>
                    v === code ? e.target.checked : values.valences.includes(v),
                  ),
                });
              }}
            />
          ))}
        </div>
        {values.valences.includes('other') ? (
          <TextField
            id={fieldId('otherLabel')}
            label={t('records:form.vaccination.otherLabel')}
            maxLength={60}
            autoComplete="off"
            value={values.otherLabel}
            error={errors.otherLabel}
            onChange={(e) => {
              change({ otherLabel: e.target.value });
            }}
          />
        ) : null}
      </fieldset>
      <div className="record-form__row">
        <TextField
          id={fieldId('product')}
          label={t('records:form.vaccination.product')}
          maxLength={120}
          autoComplete="off"
          value={values.product}
          error={errors.product}
          onChange={(e) => {
            change({ product: e.target.value });
          }}
        />
        <TextField
          id={fieldId('manufacturer')}
          label={t('records:form.vaccination.manufacturer')}
          maxLength={120}
          autoComplete="off"
          value={values.manufacturer}
          error={errors.manufacturer}
          onChange={(e) => {
            change({ manufacturer: e.target.value });
          }}
        />
        <TextField
          id={fieldId('batch')}
          label={t('records:form.vaccination.batch')}
          maxLength={40}
          autoComplete="off"
          value={values.batch}
          error={errors.batch}
          onChange={(e) => {
            change({ batch: e.target.value });
          }}
        />
      </div>
      <div className="record-form__row">
        <TextField
          id={fieldId('validFrom')}
          type="date"
          label={t('records:form.vaccination.validFrom')}
          value={values.validFrom}
          error={errors.validFrom}
          onChange={(e) => {
            change({ validFrom: e.target.value });
          }}
        />
        <TextField
          id={fieldId('validUntil')}
          type="date"
          label={t('records:form.vaccination.validUntil')}
          value={values.validUntil}
          error={errors.validUntil}
          onChange={(e) => {
            change({ validUntil: e.target.value });
          }}
        />
      </div>
      {rabies ? (
        <Select
          id={fieldId('rabiesClassification')}
          label={t('records:rabies.label')}
          hint={t('records:rabies.provisional')}
          value={values.rabiesClassification}
          error={errors.rabiesClassification}
          onChange={(e) => {
            change({ rabiesClassification: e.target.value });
          }}
        >
          <option value="">{t('records:rabies.auto')}</option>
          {RABIES_VALUES.map((value) => (
            <option key={value} value={value}>
              {t(`records:rabies.${value}`)}
            </option>
          ))}
        </Select>
      ) : null}
      <VetPick values={values} change={change} />
      <div className="record-form__row">
        <TextField
          id={fieldId('vetName')}
          label={t('records:form.vaccination.vetName')}
          maxLength={120}
          autoComplete="off"
          value={values.vetName}
          error={errors.vetName}
          onChange={(e) => {
            change({ vetName: e.target.value });
          }}
        />
        <TextField
          id={fieldId('clinic')}
          label={t('records:form.vaccination.clinic')}
          maxLength={120}
          autoComplete="off"
          value={values.clinic}
          error={errors.clinic}
          onChange={(e) => {
            change({ clinic: e.target.value });
          }}
        />
      </div>
      {editing || hideSeries ? null : <BoosterProposal {...props} />}
    </>
  );
}
