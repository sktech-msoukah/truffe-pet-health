// Planned appointment fields [US-029] [FR-076] (CL-10): a required time and the reminder leads (default 1 day before).
import { type ReactElement } from 'react';
import { TimeField } from '../../components/ui/index.ts';
import { LEAD_OPTIONS, fieldId } from './form-model.ts';
import { LeadDaysField } from './LeadDaysField.tsx';
import { type SectionProps } from './section.ts';
import { useT } from './useT.ts';

export function AppointmentFields({ values, errors, change, editing }: SectionProps): ReactElement {
  const t = useT();
  return (
    <>
      <TimeField
        id={fieldId('time')}
        label={t('records:form.time')}
        required
        requiredMarker="*"
        value={values.time}
        error={errors.time}
        onChange={(e) => {
          change({ time: e.target.value });
        }}
      />
      {editing ? null : (
        <LeadDaysField
          legend={t('records:form.visit.planLeadDays')}
          idPrefix={fieldId('appointmentLeadDays')}
          options={LEAD_OPTIONS}
          value={values.appointmentLeadDays}
          error={errors.appointmentLeadDays}
          onChange={(next) => {
            change({ appointmentLeadDays: next });
          }}
        />
      )}
    </>
  );
}
