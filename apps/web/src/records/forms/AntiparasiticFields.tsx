// Antiparasitic fields [US-026] [US-027] [FR-067] [FR-068] [FR-069] (CL-07): echinococcus only for dogs, with a
// required time, vet and clinic; the owner warning shows before saving.
import { type Species } from '@truffe-pet-health/shared/pets/species';
import { ANTIPARASITIC_RECORD_TYPES, ADMINISTERED_BY } from '@truffe-pet-health/shared/api/records';
import { type ReactElement } from 'react';
import { Alert, Select, TextField, TimeField } from '../../components/ui/index.ts';
import { fieldId } from './form-model.ts';
import { RecurrenceFields } from './RecurrenceFields.tsx';
import { type SectionProps } from './section.ts';
import { useT } from './useT.ts';
import { VetPick } from './VetPick.tsx';

export interface AntiparasiticFieldsProps extends SectionProps {
  species: Species;
  hideSeries: boolean;
}

export function AntiparasiticFields(props: AntiparasiticFieldsProps): ReactElement {
  const { values, errors, change, species, hideSeries, editing } = props;
  const t = useT();
  const types = ANTIPARASITIC_RECORD_TYPES.filter((x) => x !== 'echinococcus' || species === 'dog');
  const echino = values.type === 'echinococcus';
  const mark = echino ? { requiredMarker: '*' } : {};
  return (
    <>
      <div className="record-form__row">
        <Select
          id={fieldId('type')}
          label={t('records:form.antiparasitic.type')}
          required
          requiredMarker="*"
          value={values.type}
          error={errors.type}
          onChange={(e) => {
            change({ type: e.target.value });
          }}
        >
          <option value="">{t('records:form.choose')}</option>
          {types.map((type) => (
            <option key={type} value={type}>
              {t(`records:antiparasitic.type.${type}`)}
            </option>
          ))}
        </Select>
        <Select
          id={fieldId('administeredBy')}
          label={t('records:form.antiparasitic.administeredBy')}
          required
          requiredMarker="*"
          value={values.administeredBy}
          error={errors.administeredBy}
          onChange={(e) => {
            change({ administeredBy: e.target.value });
          }}
        >
          <option value="">{t('records:form.choose')}</option>
          {ADMINISTERED_BY.map((who) => (
            <option key={who} value={who}>
              {t(`records:antiparasitic.administeredBy.${who}`)}
            </option>
          ))}
        </Select>
      </div>
      {echino && values.administeredBy === 'owner' ? (
        <Alert tone="warning">
          <p>
            <strong>{t('records:echinococcusWarning.title')}</strong>
          </p>
          <p>{t('records:echinococcusWarning.body')}</p>
        </Alert>
      ) : null}
      <TextField
        id={fieldId('product')}
        label={t('records:form.antiparasitic.product')}
        maxLength={120}
        autoComplete="off"
        value={values.product}
        error={errors.product}
        onChange={(e) => {
          change({ product: e.target.value });
        }}
      />
      <TimeField
        id={fieldId('time')}
        label={t(echino ? 'records:form.time' : 'records:form.timeOptional')}
        {...mark}
        value={values.time}
        error={errors.time}
        onChange={(e) => {
          change({ time: e.target.value });
        }}
      />
      <VetPick values={values} change={change} />
      <div className="record-form__row">
        <TextField
          id={fieldId('vetName')}
          label={t('records:form.antiparasitic.vetName')}
          {...mark}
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
          label={t('records:form.antiparasitic.clinic')}
          {...mark}
          maxLength={120}
          autoComplete="off"
          value={values.clinic}
          error={errors.clinic}
          onChange={(e) => {
            change({ clinic: e.target.value });
          }}
        />
      </div>
      {editing || hideSeries ? null : <RecurrenceFields {...props} />}
    </>
  );
}
