// Booster proposal of a vaccination [US-024] [FR-065] (CL-05): on by default when the validity end is today or later,
// off with a hint when it has passed. Leads 60/30/7 for rabies, 30/7 otherwise.
import { type ReactElement } from 'react';
import { Alert, Switch, TextField } from '../../components/ui/index.ts';
import { LEAD_OPTIONS, boosterOf, fieldId } from './form-model.ts';
import { LeadDaysField } from './LeadDaysField.tsx';
import { type SectionProps } from './section.ts';
import { useT } from './useT.ts';

export function BoosterProposal({ values, errors, change, ctx }: SectionProps): ReactElement {
  const t = useT();
  const booster = boosterOf(values, ctx);
  if (!booster.available) {
    return (
      <p className="ui-field__hint record-form__hint" id="record-booster-needs">
        {t('records:booster.needsValidUntil')}
      </p>
    );
  }
  return (
    <fieldset className="record-form__section">
      <legend className="record-form__legend">{t('records:booster.toggle')}</legend>
      <Switch
        id={fieldId('boosterEnabled')}
        label={t('records:booster.toggle')}
        checked={booster.enabled}
        onCheckedChange={(checked) => {
          change({ boosterEnabled: checked });
        }}
      />
      {booster.passed ? <Alert tone="info">{t('records:booster.passedHint')}</Alert> : null}
      {booster.enabled ? (
        <>
          <TextField
            id={fieldId('boosterTitle')}
            label={t('records:booster.title')}
            maxLength={120}
            autoComplete="off"
            value={booster.title}
            error={errors.boosterTitle}
            onChange={(e) => {
              change({ boosterTitle: e.target.value });
            }}
          />
          <TextField
            id={fieldId('boosterDueDate')}
            type="date"
            label={t('records:booster.dueDate')}
            value={booster.dueDate}
            error={errors.boosterDueDate}
            onChange={(e) => {
              change({ boosterDueDate: e.target.value });
            }}
          />
          <LeadDaysField
            legend={t('records:booster.leadDays')}
            idPrefix={fieldId('boosterLeadDays')}
            options={LEAD_OPTIONS}
            value={booster.leadDays}
            error={errors.boosterLeadDays}
            onChange={(next) => {
              change({ boosterLeadDays: next });
            }}
          />
        </>
      ) : null}
    </fieldset>
  );
}
