// Health condition fields [US-029] [FR-078] [FR-079] (CL-11): name, type, partial "since" (YYYY, YYYY-MM or a full
// date) and status. Captured and stored as typed: never interpreted, no advice, no inference.
import { CONDITION_STATUSES, CONDITION_TYPES } from '@truffe-pet-health/shared/api/records';
import { type ReactElement } from 'react';
import { Select, TextField } from '../../components/ui/index.ts';
import { fieldId } from './form-model.ts';
import { type SectionProps } from './section.ts';
import { useT } from './useT.ts';

export function ConditionFields({ values, errors, change }: SectionProps): ReactElement {
  const t = useT();
  return (
    <>
      <TextField
        id={fieldId('name')}
        label={t('records:form.condition.name')}
        required
        requiredMarker="*"
        maxLength={120}
        autoComplete="off"
        value={values.name}
        error={errors.name}
        onChange={(e) => {
          change({ name: e.target.value });
        }}
      />
      <div className="record-form__row">
        <Select
          id={fieldId('conditionType')}
          label={t('records:form.condition.conditionType')}
          required
          requiredMarker="*"
          value={values.conditionType}
          error={errors.conditionType}
          onChange={(e) => {
            change({ conditionType: e.target.value });
          }}
        >
          <option value="">{t('records:form.choose')}</option>
          {CONDITION_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(`records:conditionType.${type}`)}
            </option>
          ))}
        </Select>
        <Select
          id={fieldId('conditionStatus')}
          label={t('records:form.condition.status')}
          value={values.conditionStatus}
          error={errors.conditionStatus}
          onChange={(e) => {
            change({ conditionStatus: e.target.value as 'active' | 'resolved' });
          }}
        >
          {CONDITION_STATUSES.map((status) => (
            <option key={status} value={status}>
              {t(`records:status.condition.${status}`)}
            </option>
          ))}
        </Select>
      </div>
      <TextField
        id={fieldId('since')}
        label={t('records:form.condition.since')}
        hint={t('records:form.condition.sinceHint')}
        placeholder={t('records:form.condition.sincePlaceholder')}
        maxLength={10}
        autoComplete="off"
        value={values.since}
        error={errors.since}
        onChange={(e) => {
          change({ since: e.target.value });
        }}
      />
      {values.conditionStatus === 'resolved' ? (
        <TextField
          id={fieldId('resolvedOn')}
          type="date"
          label={t('records:form.condition.resolvedOn')}
          value={values.resolvedOn}
          error={errors.resolvedOn}
          onChange={(e) => {
            change({ resolvedOn: e.target.value });
          }}
        />
      ) : null}
    </>
  );
}
