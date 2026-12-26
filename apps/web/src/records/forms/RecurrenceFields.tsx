// Recurrence of an antiparasitic treatment [US-027] [FR-068] (CL-07): empty by default, no suggestion. The reminder
// leads offered are only those that fit the interval (004 `lead_exceeds_interval`).
import { type ReactElement } from 'react';
import { Checkbox, Select, TextField } from '../../components/ui/index.ts';
import {
  fieldId,
  recurrenceLeadOptions,
  recurrenceLeads,
  type RecurrenceUnit,
} from './form-model.ts';
import { LeadDaysField } from './LeadDaysField.tsx';
import { type SectionProps } from './section.ts';
import { useT } from './useT.ts';

const UNITS: RecurrenceUnit[] = ['days', 'weeks', 'months'];

export function RecurrenceFields({ values, errors, change, ctx }: SectionProps): ReactElement {
  const t = useT();
  const interval = Math.max(1, Number(values.every) || 1);
  return (
    <fieldset className="record-form__section">
      <legend className="record-form__legend">{t('records:form.antiparasitic.recurrence')}</legend>
      <Checkbox
        id="record-repeats"
        label={t('records:form.antiparasitic.recurrence')}
        checked={values.repeats}
        onChange={(e) => {
          change({ repeats: e.target.checked });
        }}
      />
      {values.repeats ? (
        <>
          <div className="record-form__row">
            <TextField
              id={fieldId('every')}
              label={t('records:form.antiparasitic.recurrenceEvery')}
              inputMode="numeric"
              autoComplete="off"
              maxLength={3}
              value={values.every}
              error={errors.every}
              onChange={(e) => {
                change({ every: e.target.value });
              }}
            />
            <Select
              id="record-unit"
              label={t('records:form.antiparasitic.recurrenceUnit')}
              value={values.unit}
              onChange={(e) => {
                change({ unit: e.target.value as RecurrenceUnit });
              }}
            >
              {UNITS.map((unit) => (
                <option key={unit} value={unit}>
                  {t(`records:form.antiparasitic.recurrenceUnits.${unit}`, { count: interval })}
                </option>
              ))}
            </Select>
          </div>
          <TextField
            id={fieldId('reminderTitle')}
            label={t('records:form.antiparasitic.reminderTitle')}
            maxLength={120}
            autoComplete="off"
            value={values.reminderTitle ?? ctx.reminderTitle(values)}
            error={errors.reminderTitle}
            onChange={(e) => {
              change({ reminderTitle: e.target.value });
            }}
          />
          <LeadDaysField
            legend={t('records:form.antiparasitic.reminderLeadDays')}
            idPrefix={fieldId('reminderLeadDays')}
            options={recurrenceLeadOptions(values)}
            value={recurrenceLeads(values, ctx)}
            error={errors.reminderLeadDays}
            onChange={(next) => {
              change({ reminderLeadDays: next });
            }}
          />
        </>
      ) : null}
    </fieldset>
  );
}
