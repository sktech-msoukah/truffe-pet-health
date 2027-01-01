// Section checkboxes of the summary form [FR-177] [NFR-022]: seven rows, the visits period select directly after
// "Vet visits" (DOM order = reading order) and a select-all / clear-all text button.
import { SUMMARY_SECTIONS, type SummarySection } from '@truffe-pet-health/shared/api/reports';
import { useId, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, Select } from '../components/ui/index.ts';

export const PERIOD_OPTIONS = ['3', '6', '12', '24', 'all'] as const;
export type PeriodOption = (typeof PERIOD_OPTIONS)[number];

export interface SectionPickerProps {
  selected: readonly SummarySection[];
  onChange: (next: SummarySection[]) => void;
  period: PeriodOption;
  onPeriodChange: (next: PeriodOption) => void;
  /** Shown under the group and linked to it when no section is ticked. */
  error?: string | undefined;
  disabled?: boolean;
}

export function SectionPicker({
  selected,
  onChange,
  period,
  onPeriodChange,
  error,
  disabled = false,
}: SectionPickerProps): ReactElement {
  const { t } = useTranslation('reports');
  const errorId = useId();
  const all = selected.length === SUMMARY_SECTIONS.length;

  function toggle(section: SummarySection, checked: boolean): void {
    const next = new Set(selected);
    if (checked) next.add(section);
    else next.delete(section);
    onChange(SUMMARY_SECTIONS.filter((s) => next.has(s)));
  }

  return (
    <fieldset
      className="reports-fieldset"
      disabled={disabled || undefined}
      aria-describedby={error ? errorId : undefined}
    >
      <legend className="ui-field__label">{t('form.sectionsLegend')}</legend>
      <Button
        variant="ghost"
        onClick={() => {
          onChange(all ? [] : [...SUMMARY_SECTIONS]);
        }}
      >
        {all ? t('form.clearAll') : t('form.selectAll')}
      </Button>
      <div className="reports-sections">
        {SUMMARY_SECTIONS.map((section) => (
          <div key={section} className="reports-sections__row">
            <Checkbox
              label={t(`sections.${section}`)}
              checked={selected.includes(section)}
              onChange={(event) => {
                toggle(section, event.target.checked);
              }}
            />
            {section === 'visits' && selected.includes('visits') ? (
              <div className="reports-sections__period">
                <Select
                  label={t('form.periodLabel')}
                  hint={t('form.periodHint')}
                  value={period}
                  onChange={(event) => {
                    onPeriodChange(event.target.value as PeriodOption);
                  }}
                >
                  {PERIOD_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {t(`form.period.${option}`)}
                    </option>
                  ))}
                </Select>
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {error ? (
        <p id={errorId} className="ui-field__error" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
