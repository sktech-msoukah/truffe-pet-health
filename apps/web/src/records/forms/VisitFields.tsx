// Vet visit fields [US-029] [FR-075] [FR-076] (CL-10): past visit or planned appointment.
import { VISIT_TYPES } from '@truffe-pet-health/shared/api/records';
import { type ReactElement } from 'react';
import { SegmentedControl, Select, TextField } from '../../components/ui/index.ts';
import { fieldId } from './form-model.ts';
import { AppointmentFields } from './AppointmentFields.tsx';
import { type SectionProps } from './section.ts';
import { useT } from './useT.ts';
import { VetPick } from './VetPick.tsx';

export function VisitFields(props: SectionProps): ReactElement {
  const { values, errors, change, editing } = props;
  const t = useT();
  return (
    <>
      <SegmentedControl<'completed' | 'planned'>
        legend={t('records:form.visit.status')}
        disabled={editing}
        options={[
          { value: 'completed', label: t('records:form.visit.past') },
          { value: 'planned', label: t('records:form.visit.plan') },
        ]}
        value={values.visitStatus}
        onChange={(next) => {
          change({ visitStatus: next });
        }}
      />
      <Select
        id={fieldId('visitType')}
        label={t('records:form.visit.visitType')}
        required
        requiredMarker="*"
        value={values.visitType}
        error={errors.visitType}
        onChange={(e) => {
          change({ visitType: e.target.value });
        }}
      >
        <option value="">{t('records:form.choose')}</option>
        {VISIT_TYPES.map((type) => (
          <option key={type} value={type}>
            {t(`records:visitType.${type}`)}
          </option>
        ))}
      </Select>
      {values.visitStatus === 'planned' ? (
        <AppointmentFields {...props} />
      ) : (
        <TextField
          id={fieldId('time')}
          label={t('records:form.timeOptional')}
          inputMode="numeric"
          maxLength={5}
          placeholder={t('records:form.timePlaceholder')}
          value={values.time}
          error={errors.time}
          onChange={(e) => {
            change({ time: e.target.value });
          }}
        />
      )}
      <div className="ui-field">
        <label htmlFor={fieldId('reason')} className="ui-field__label">
          {t('records:form.visit.reason')}
        </label>
        <textarea
          id={fieldId('reason')}
          className="ui-input record-form__textarea"
          maxLength={500}
          value={values.reason}
          aria-invalid={errors.reason ? true : undefined}
          onChange={(e) => {
            change({ reason: e.target.value });
          }}
        />
        {errors.reason ? <p className="ui-field__error">{errors.reason}</p> : null}
      </div>
      <VetPick values={values} change={change} />
      <div className="record-form__row">
        <TextField
          id={fieldId('vetName')}
          label={t('records:form.visit.vetName')}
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
          label={t('records:form.visit.clinic')}
          maxLength={120}
          autoComplete="off"
          value={values.clinic}
          error={errors.clinic}
          onChange={(e) => {
            change({ clinic: e.target.value });
          }}
        />
      </div>
    </>
  );
}
