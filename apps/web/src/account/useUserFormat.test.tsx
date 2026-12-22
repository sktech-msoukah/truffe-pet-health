import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { type ReactElement, type ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { createQueryClient, queryKeys } from '../api/queries.ts';
import { initI18n } from '../i18n/index.ts';
import { bindUserFormat, useUserFormat } from './useUserFormat.ts';

const session = (timeZone: string, language: 'fr' | 'en') => ({
  sub: '11111111-1111-4111-8111-111111111111',
  status: 'active',
  language,
  timeZone,
  mfaEnabled: false,
  createdAt: '2026-01-01T00:00:00Z',
  staffRoles: [],
  pendingAcceptances: [],
  mfaResetPending: false,
});

async function setup(data?: ReturnType<typeof session>) {
  const i18n = await initI18n({ lng: 'en' });
  const client = createQueryClient();
  if (data) client.setQueryData(queryKeys.session, data);
  const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
    </QueryClientProvider>
  );
  return renderHook(() => useUserFormat(), { wrapper });
}

describe('useUserFormat', () => {
  it('[FR-019] [US-008] Dublin and Paris show the same instant at different local times', () => {
    const dublin = bindUserFormat('en', 'Europe/Dublin');
    const paris = bindUserFormat('en', 'Europe/Paris');
    expect(dublin.formatTime('2026-12-01T12:00:00Z')).toBe('12:00');
    expect(paris.formatTime('2026-12-01T12:00:00Z')).toBe('13:00');
  });

  it('[FR-019] [US-008] DST 2027-03-28: 01:30Z is 01:30 in Dublin (before) and 03:30 in Paris (after)', () => {
    expect(bindUserFormat('fr', 'Europe/Dublin').formatDateTime('2027-03-28T01:30:00Z')).toBe(
      '28/03/2027 02:30',
    );
    expect(bindUserFormat('fr', 'Europe/Paris').formatDateTime('2027-03-28T01:30:00Z')).toBe(
      '28/03/2027 03:30',
    );
  });

  it('[FR-019] [US-008] DST 2027-10-31: the repeated hour differs between Dublin and Paris', () => {
    expect(bindUserFormat('en', 'Europe/Dublin').formatTime('2027-10-31T01:30:00Z')).toBe('01:30');
    expect(bindUserFormat('en', 'Europe/Paris').formatTime('2027-10-31T01:30:00Z')).toBe('02:30');
  });

  it('[FR-019] [US-008] a signed-in user gets the session zone and language', async () => {
    const { result } = await setup(session('Europe/Paris', 'fr'));
    expect(result.current.timeZone).toBe('Europe/Paris');
    expect(result.current.lang).toBe('fr');
    expect(result.current.formatDateTime('2026-12-01T12:00:00Z')).toBe('01/12/2026 13:00');
  });

  it('[FR-019] a visitor gets the device zone and the UI language', async () => {
    const { result } = await setup();
    expect(result.current.lang).toBe('en');
    expect(result.current.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('[FR-019] numbers follow the language separators', () => {
    expect(bindUserFormat('fr', 'UTC').formatNumber(23.4)).toBe('23,4');
    expect(bindUserFormat('en', 'UTC').formatNumber(23.4)).toBe('23.4');
  });
});
