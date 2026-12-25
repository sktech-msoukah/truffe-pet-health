// Snooze menu [US-035] [FR-094] [NFR-022]: presets (1 day, 3 days, 1 week) and "until a date" with a native
// date input. Snoozing only pushes notifications back, never the due date.
import {
  SNOOZE_PRESETS,
  SnoozeInputSchema,
  type SnoozeInput,
} from '@truffe-pet-health/shared/api/reminders';
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Menu, TextField, type MenuItem } from '../../components/ui/index.ts';

export interface SnoozeMenuProps {
  onSnooze: (snooze: SnoozeInput) => void;
  /** Visible and accessible name of the trigger (default: the reminders catalogue title). */
  label?: string;
}

export function SnoozeMenu({ onSnooze, label }: SnoozeMenuProps): ReactElement {
  const { t } = useTranslation('reminders');
  const [custom, setCustom] = useState(false);
  const [until, setUntil] = useState('');
  const [invalid, setInvalid] = useState(false);
  const items: MenuItem[] = [
    ...SNOOZE_PRESETS.map((preset) => ({
      id: preset,
      label: t(`snooze.preset.${preset}`),
      onSelect: () => {
        onSnooze({ preset });
      },
    })),
    {
      id: 'custom',
      label: t('snooze.custom'),
      onSelect: () => {
        setCustom(true);
      },
    },
  ];
  const submit = (): void => {
    const parsed = SnoozeInputSchema.safeParse({ until });
    if (!parsed.success) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setCustom(false);
    onSnooze(parsed.data);
  };
  return (
    <>
      <Menu label={label ?? t('snooze.title')} items={items} />
      <Dialog
        open={custom}
        onClose={() => {
          setCustom(false);
          setInvalid(false);
        }}
        title={t('snooze.custom')}
        description={t('snooze.body')}
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setCustom(false);
              }}
            >
              {t('form.cancel')}
            </Button>
            <Button onClick={submit}>{t('snooze.submit')}</Button>
          </>
        }
      >
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <TextField
            type="date"
            label={t('snooze.until')}
            value={until}
            required
            error={invalid ? t('issue.required', { ns: 'errors' }) : undefined}
            onChange={(event) => {
              setUntil(event.target.value);
            }}
          />
        </form>
      </Dialog>
    </>
  );
}
