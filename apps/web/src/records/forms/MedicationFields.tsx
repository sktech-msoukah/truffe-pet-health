// Medication course fields [US-028] [FR-070] [FR-073] (CL-08): the dosage is typed and stored verbatim (never trimmed,
// reformatted or parsed) and DISC-5 sits right next to it.
import { MEDICATION_ROUTES } from '@truffe-pet-health/shared/api/records';
import { type ReactElement } from 'react';
import { Link } from 'react-router';
import { Alert, Checkbox, Disc5Notice, Select, TextField } from '../../components/ui/index.ts';
import { fieldId, type EndKind } from './form-model.ts';
import { DoseScheduleEditor } from './DoseScheduleEditor.tsx';
import { type SectionProps } from './section.ts';
import { useT } from './useT.ts';
import { VetPick } from './VetPick.tsx';

export interface MedicationFieldsProps extends SectionProps {
  /** A dose is already recorded: schedule and first day are locked (CL-08). */
  scheduleLocked: boolean;
  recordPath: string | null;
}

export function MedicationFields({
  values,
  errors,
  change,
  scheduleLocked,
  recordPath,
}: MedicationFieldsProps): ReactElement {
  const t = useT();
  return (
    <>
      <TextField
        id={fieldId('medication')}
        label={t('records:form.medication.medication')}
        required
        requiredMarker="*"
        maxLength={120}
        autoComplete="off"
        value={values.medication}
        error={errors.medication}
        onChange={(e) => {
          change({ medication: e.target.value });
        }}
      />
      <div className="record-form__field">
        <div className={['ui-field', errors.dosageText ? 'ui-field--error' : ''].join(' ').trim()}>
          <label htmlFor={fieldId('dosageText')} className="ui-field__label">
            {t('records:form.medication.dosageText')}
            <span className="ui-field__required" aria-hidden="true">
              {' *'}
            </span>
          </label>
          <p className="ui-field__hint" id="record-dosageText-hint">
            {t('records:form.medication.dosageHint')}
          </p>
          <textarea
            id={fieldId('dosageText')}
            className="ui-input record-form__textarea record-form__verbatim"
            maxLength={500}
            required
            spellCheck={false}
            value={values.dosageText}
            aria-invalid={errors.dosageText ? true : undefined}
            aria-describedby={
              errors.dosageText
                ? 'record-dosageText-hint record-dosageText-error'
                : 'record-dosageText-hint'
            }
            onChange={(e) => {
              change({ dosageText: e.target.value });
            }}
          />
          {errors.dosageText ? (
            <p id="record-dosageText-error" className="ui-field__error">
              {errors.dosageText}
            </p>
          ) : null}
        </div>
        <Disc5Notice label={t('records:dosage.label')}>{t('records:disc5')}</Disc5Notice>
      </div>
      <VetPick values={values} change={change} target="prescriber" />
      <div className="record-form__row">
        <Select
          id={fieldId('route')}
          label={t('records:form.medication.route')}
          value={values.route}
          error={errors.route}
          onChange={(e) => {
            change({ route: e.target.value });
          }}
        >
          <option value="">{t('records:form.choose')}</option>
          {MEDICATION_ROUTES.map((route) => (
            <option key={route} value={route}>
              {t(`records:route.${route}`)}
            </option>
          ))}
        </Select>
        <TextField
          id={fieldId('prescriber')}
          label={t('records:form.medication.prescriber')}
          maxLength={120}
          autoComplete="off"
          value={values.prescriber}
          error={errors.prescriber}
          onChange={(e) => {
            change({ prescriber: e.target.value });
          }}
        />
      </div>
      {scheduleLocked ? (
        <Alert tone="warning">
          <p>{t('records:course.scheduleLocked')}</p>
          {recordPath ? <Link to={recordPath}>{t('records:course.stopAndNew')}</Link> : null}
        </Alert>
      ) : null}
      <TextField
        id={fieldId('start')}
        type="date"
        label={t('records:form.medication.start')}
        required
        requiredMarker="*"
        disabled={scheduleLocked}
        value={values.start}
        error={errors.start}
        onChange={(e) => {
          change({ start: e.target.value });
        }}
      />
      <DoseScheduleEditor
        values={values}
        errors={errors}
        change={change}
        disabled={scheduleLocked}
      />
      <Select
        id={fieldId('endKind')}
        label={t('records:form.medication.end')}
        value={values.endKind}
        error={errors.endKind}
        onChange={(e) => {
          change({ endKind: e.target.value as EndKind });
        }}
      >
        <option value="days">{t('records:form.medication.endDays')}</option>
        <option value="until">{t('records:form.medication.endUntil')}</option>
        <option value="ongoing">{t('records:form.medication.endOngoing')}</option>
      </Select>
      {values.endKind === 'days' ? (
        <TextField
          id={fieldId('endCount')}
          label={t('records:form.medication.endCount')}
          inputMode="numeric"
          autoComplete="off"
          maxLength={3}
          value={values.endCount}
          error={errors.endCount}
          onChange={(e) => {
            change({ endCount: e.target.value });
          }}
        />
      ) : null}
      {values.endKind === 'until' ? (
        <TextField
          id={fieldId('endDate')}
          type="date"
          label={t('records:form.medication.endDate')}
          value={values.endDate}
          error={errors.endDate}
          onChange={(e) => {
            change({ endDate: e.target.value });
          }}
        />
      ) : null}
      <Checkbox
        id="record-doseEmails"
        label={t('records:form.medication.doseEmails')}
        checked={values.doseEmails}
        onChange={(e) => {
          change({ doseEmails: e.target.checked });
        }}
      />
    </>
  );
}
