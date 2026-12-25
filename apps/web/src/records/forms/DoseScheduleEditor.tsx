// Dose schedule editor [US-028] [FR-070] (CL-08): three kinds (fixed times, every N hours, weekdays).
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Checkbox,
  SegmentedControl,
  TextField,
  TimeField,
} from '../../components/ui/index.ts';
import { fieldId, type ScheduleKind } from './form-model.ts';
import { type SectionProps } from './section.ts';
import { useT } from './useT.ts';

const MAX_TIMES = 12;
const ISO_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;

export function DoseScheduleEditor({
  values,
  errors,
  change,
  disabled,
}: Pick<SectionProps, 'values' | 'errors' | 'change'> & { disabled: boolean }): ReactElement {
  const t = useT();
  const { i18n } = useTranslation();
  const dayName = (iso: number): string =>
    new Intl.DateTimeFormat(i18n.language, { weekday: 'long', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2024, 0, iso)),
    );
  const setTime = (index: number, value: string): void => {
    change({ times: values.times.map((x, i) => (i === index ? value : x)) });
  };
  const timesBlock = (
    <fieldset className="record-form__section">
      <legend className="record-form__legend">{t('records:form.medication.times')}</legend>
      {values.times.map((time, index) => (
        <div className="record-form__time-row" key={index}>
          <TimeField
            id={index === 0 ? fieldId('times') : `${fieldId('times')}-${index}`}
            label={`${t('records:form.medication.times')} ${index + 1}`}
            value={time}
            disabled={disabled}
            error={index === 0 ? errors.times : undefined}
            onChange={(e) => {
              setTime(index, e.target.value);
            }}
          />
          {values.times.length > 1 ? (
            <Button
              variant="ghost"
              disabled={disabled}
              aria-label={`${t('records:form.medication.removeTime')} ${index + 1}`}
              onClick={() => {
                change({ times: values.times.filter((_, i) => i !== index) });
              }}
            >
              {t('records:form.medication.removeTime')}
            </Button>
          ) : null}
        </div>
      ))}
      {values.times.length < MAX_TIMES ? (
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() => {
            change({ times: [...values.times, ''] });
          }}
        >
          {t('records:form.medication.addTime')}
        </Button>
      ) : null}
    </fieldset>
  );
  return (
    <div className="record-form__stack">
      <SegmentedControl<ScheduleKind>
        legend={t('records:form.medication.schedule')}
        disabled={disabled}
        options={[
          { value: 'times', label: t('records:form.medication.scheduleTimes') },
          { value: 'every_hours', label: t('records:form.medication.scheduleEveryHours') },
          { value: 'weekdays', label: t('records:form.medication.scheduleWeekdays') },
        ]}
        value={values.scheduleKind}
        onChange={(next) => {
          change({ scheduleKind: next });
        }}
      />
      {values.scheduleKind === 'times' ? timesBlock : null}
      {values.scheduleKind === 'every_hours' ? (
        <div className="record-form__row">
          <TextField
            id={fieldId('everyHours')}
            label={t('records:form.medication.everyHours')}
            inputMode="numeric"
            autoComplete="off"
            maxLength={2}
            disabled={disabled}
            value={values.everyHours}
            error={errors.everyHours}
            onChange={(e) => {
              change({ everyHours: e.target.value });
            }}
          />
          <TimeField
            id={fieldId('firstTime')}
            label={t('records:form.medication.firstTime')}
            disabled={disabled}
            value={values.firstTime}
            error={errors.firstTime}
            onChange={(e) => {
              change({ firstTime: e.target.value });
            }}
          />
        </div>
      ) : null}
      {values.scheduleKind === 'weekdays' ? (
        <>
          <fieldset className="record-form__section">
            <legend className="record-form__legend">{t('records:form.medication.weekdays')}</legend>
            <div className="record-form__checks">
              {ISO_DAYS.map((iso, index) => (
                <Checkbox
                  key={iso}
                  id={index === 0 ? fieldId('weekdays') : `${fieldId('weekdays')}-${iso}`}
                  label={dayName(iso)}
                  disabled={disabled}
                  checked={values.weekdays.includes(iso)}
                  {...(index === 0 && errors.weekdays ? { error: errors.weekdays } : {})}
                  onChange={(e) => {
                    change({
                      weekdays: ISO_DAYS.filter((d) =>
                        d === iso ? e.target.checked : values.weekdays.includes(d),
                      ),
                    });
                  }}
                />
              ))}
            </div>
          </fieldset>
          {timesBlock}
        </>
      ) : null}
    </div>
  );
}
