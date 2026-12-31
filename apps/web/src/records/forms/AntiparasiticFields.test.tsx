import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { initI18n } from '../../i18n/index.ts';
import { AntiparasiticFields } from './AntiparasiticFields.tsx';
import { EMPTY_VALUES, type FormContext, type FormValues } from './form-model.ts';

vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: vi.fn(() => Promise.resolve({})),
}));

const ctx: FormContext = {
  today: '2026-06-01',
  profileTimeZone: 'Europe/Paris',
  defaultLeadDays: [7, 0],
  boosterTitle: () => 'Booster',
  reminderTitle: () => 'Reminder',
};

function Host({ initial }: { initial: Partial<FormValues> }): ReactElement {
  const [values, setValues] = useState<FormValues>({
    ...EMPTY_VALUES,
    category: 'antiparasitic',
    ...initial,
  });
  return (
    <AntiparasiticFields
      values={values}
      errors={{}}
      change={(p) => {
        setValues((v) => ({ ...v, ...p }));
      }}
      ctx={ctx}
      editing
      species="dog"
      hideSeries
    />
  );
}

async function setup(initial: Partial<FormValues>): Promise<void> {
  const i18n = await initI18n({ lng: 'en' });
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <Host initial={initial} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe('AntiparasiticFields time zone [FR-068]', () => {
  it('is hidden without echinococcus or without a time', async () => {
    await setup({ type: 'tick', time: '10:00' });
    expect(screen.queryByLabelText('Time zone of the treatment')).toBeNull();
  });

  it('is hidden for echinococcus without a time', async () => {
    await setup({ type: 'echinococcus', time: '' });
    expect(screen.queryByLabelText('Time zone of the treatment')).toBeNull();
  });

  it('defaults to the profile zone and the hint follows the choice', async () => {
    await setup({ type: 'echinococcus', time: '10:00' });
    const select = screen.getByLabelText('Time zone of the treatment');
    expect((select as HTMLSelectElement).value).toBe('');
    expect(screen.getByRole('option', { name: /profile.s time zone/i })).toBeTruthy();
    expect(screen.getByText('Time in Europe/Paris')).toBeTruthy();
    await userEvent.selectOptions(select, 'UTC');
    expect(screen.getByText('Time in UTC')).toBeTruthy();
  });
});
