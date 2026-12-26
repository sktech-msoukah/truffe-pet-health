// Shared fixtures and render helper of the course and appointment tests (synthetic data only).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import { type ReactElement } from 'react';
import { afterEach, beforeEach, vi } from 'vitest';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { queryKeys } from '../../api/queries.ts';
import { initI18n } from '../../i18n/index.ts';
import { RecordDetailPage } from '../RecordDetailPage.tsx';

export const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
export const REC = '01JAAAAAAAAAAAAAAAAAAAAA01';
export const SERIES = '01JAAAAAAAAAAAAAAAAAAAAA02';
export const TODAY = '2026-12-25';

/**
 * Pins the clock (Date only, so timers and `waitFor` keep working) to TODAY at noon UTC, so the tests never depend on
 * the real date (CL-26). Call once at the top level of a test file.
 */
export function freezeToday(): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

export function course(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recordId: REC,
    petId: PET,
    category: 'medication',
    date: '2026-12-20',
    medication: 'Amoxicillin',
    dosageText: '  1 tablet\n  twice a day  ',
    start: '2026-12-20',
    origin: { type: 'manual' },
    documents: [],
    linkedReminders: [],
    warnings: [],
    createdAt: '2026-12-20T10:00:00Z',
    updatedAt: '2026-12-20T10:00:00Z',
    version: 2,
    course: {
      state: 'active',
      nextDose: { occurrenceId: `${SERIES}.x`, dueDate: TODAY, dueTime: '20:00' },
    },
    ...extra,
  };
}

export function appointment(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recordId: REC,
    petId: PET,
    category: 'visit',
    status: 'planned',
    date: '2026-12-24',
    time: '10:30',
    visitType: 'check_up',
    reason: 'Annual check',
    vetName: 'Dr Martin',
    clinic: 'Clinique du Parc',
    origin: { type: 'manual' },
    documents: [],
    linkedReminders: [{ seriesId: SERIES, kind: 'appointment', state: 'active', managed: true }],
    warnings: [],
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    version: 3,
    ...extra,
  };
}

export function dose(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    occurrenceId: `${SERIES}.${SERIES}.1`,
    seq: 1,
    dueDate: TODAY,
    dueTime: '08:00',
    state: 'due',
    projected: false,
    version: 1,
    ...extra,
  };
}

export function doseList(items: Record<string, unknown>[]): Record<string, unknown> {
  return {
    recordId: REC,
    medication: 'Amoxicillin',
    dosageText: '  1 tablet\n  twice a day  ',
    today: TODAY,
    items,
  };
}

function Where(): ReactElement {
  const l = useLocation();
  return <output data-testid="where">{`${l.pathname}|${JSON.stringify(l.state)}`}</output>;
}

/** Renders the record detail page (course and appointment sections included) or a given element. */
export async function renderRecord(
  options: { state?: unknown; lng?: 'en' | 'fr'; element?: ReactElement } = {},
): Promise<RenderResult & { client: QueryClient }> {
  const lng = options.lng ?? 'en';
  const i18n = await initI18n({ lng });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.session, {
    sub: 'u',
    status: 'active',
    language: lng,
    timeZone: 'UTC',
    mfaEnabled: true,
    createdAt: '2026-01-01T00:00:00Z',
    staffRoles: [],
    pendingAcceptances: [],
    mfaResetPending: false,
  });
  const view = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter
          initialEntries={[{ pathname: `/app/pets/${PET}/records/${REC}`, state: options.state }]}
        >
          <Routes>
            <Route
              path="/app/pets/:petId/records/:recordId"
              element={options.element ?? <RecordDetailPage />}
            />
            <Route path="/app/pets/:petId/records" element={<p>timeline</p>} />
          </Routes>
          <Where />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { ...view, client };
}
