// Lead times of a reminder as a checkbox group [FR-065] [FR-068] [FR-076]; values among the 004 set.
import { type ReactElement } from 'react';
import { Checkbox } from '../../components/ui/index.ts';
import { useT } from './useT.ts';

export interface LeadDaysFieldProps {
  legend: string;
  idPrefix: string;
  options: readonly number[];
  value: readonly number[];
  onChange: (next: number[]) => void;
  error?: string | undefined;
}

export function LeadDaysField({
  legend,
  idPrefix,
  options,
  value,
  onChange,
  error,
}: LeadDaysFieldProps): ReactElement {
  const t = useT();
  return (
    <fieldset className="record-form__section">
      <legend className="record-form__legend">{legend}</legend>
      <div className="record-form__checks">
        {options.map((days, index) => (
          <Checkbox
            key={days}
            id={index === 0 ? idPrefix : `${idPrefix}-${days}`}
            label={t(`reminders:leadDays.d${days}`)}
            checked={value.includes(days)}
            {...(index === 0 && error ? { error } : {})}
            onChange={(e) => {
              onChange(options.filter((d) => (d === days ? e.target.checked : value.includes(d))));
            }}
          />
        ))}
      </div>
    </fieldset>
  );
}
