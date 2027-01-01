import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { initI18n } from '../i18n/index.ts';

const api = vi.hoisted(() => ({
  apiRequest: vi.fn<(path: string, options?: { body?: unknown }) => Promise<unknown>>(),
}));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { loadReportsI18n } from './i18n.ts';
import { SummaryPage } from './SummaryPage.tsx';

vi.setConfig({ testTimeout: 30_000 });

const PET_ID = '01HZZZZZZZZZZZZZZZZZZZZZZA';
const PET = {
  pet: {
    petId: PET_ID,
    name: 'Rex',
    species: 'dog',
    status: 'active',
    createdAt: '2026-01-01T10:00:00Z',
    updatedAt: '2026-05-01T10:00:00Z',
    version: 1,
  },
  derived: { frenchCategoryApplicable: false, readOnly: false },
  warnings: [],
};

function answer(summary: () => Promise<unknown>): void {
  api.apiRequest.mockImplementation((path: string) =>
    path.endsWith('/summary') ? summary() : Promise.resolve(PET),
  );
}

async function show(lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  await loadReportsI18n();
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter initialEntries={[`/app/pets/${PET_ID}/summary`]}>
          <Routes>
            <Route path="/app/pets/:petId/summary" element={<SummaryPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

function violations(result: Awaited<ReturnType<typeof axe>>): string[] {
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`);
}

function summaryBody(): Record<string, unknown> {
  const call = api.apiRequest.mock.calls.find(([path]) => path.endsWith('/summary'));
  return (call?.[1] as { body: Record<string, unknown> }).body;
}

beforeEach(() => {
  api.apiRequest.mockReset();
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});

describe('SummaryPage [US-059] [FR-177] [FR-178]', () => {
  it('[FR-177] shows seven ticked sections, the 12 months period and the account language; owner fields hidden', async () => {
    answer(() => Promise.resolve(new Blob(['x'])));
    await show('en');
    expect(await screen.findByRole('heading', { level: 1, name: 'Health summary' })).toBeTruthy();
    const boxes = await screen.findAllByRole('checkbox');
    // seven sections + the owner box
    expect(boxes).toHaveLength(8);
    expect(boxes.slice(0, 7).every((b) => (b as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByLabelText<HTMLSelectElement>('Visits period').value).toBe('12');
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'English' }).checked).toBe(true);
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('[FR-178] defaults the language to French for a French account', async () => {
    answer(() => Promise.resolve(new Blob(['x'])));
    await show('fr');
    const fr = await screen.findByRole('radio', { name: 'Français' });
    expect((fr as HTMLInputElement).checked).toBe(true);
  });

  it('[US-059] disables Generate with no section and says why in words', async () => {
    answer(() => Promise.resolve(new Blob(['x'])));
    const user = userEvent.setup();
    await show('en');
    await user.click(await screen.findByRole('button', { name: 'Clear all' }));
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Generate the PDF' }).disabled,
    ).toBe(true);
    expect(screen.getByText('Choose at least one section.')).toBeTruthy();
    expect(screen.queryByLabelText('Visits period')).toBeNull();
  });

  it('[US-059] sends language, ticked sections and period, then shows the result', async () => {
    answer(() => Promise.resolve(new Blob(['%PDF'], { type: 'application/pdf' })));
    const user = userEvent.setup();
    await show('en');
    await user.click(await screen.findByRole('button', { name: 'Clear all' }));
    await user.click(screen.getByRole('checkbox', { name: 'Vaccinations' }));
    await user.click(screen.getByRole('checkbox', { name: 'Vet visits' }));
    await user.selectOptions(screen.getByLabelText('Visits period'), '6');
    await user.click(screen.getByRole('radio', { name: 'Français' }));
    await user.click(screen.getByRole('button', { name: 'Generate the PDF' }));
    expect(await screen.findByRole('heading', { name: 'Your summary is ready' })).toBeTruthy();
    expect(summaryBody()).toEqual({
      language: 'fr',
      sections: ['vaccinations', 'visits'],
      visitsPeriodMonths: 6,
    });
    expect(screen.getByRole('link', { name: 'Download' })).toBeTruthy();
  });

  it('[FR-178] owner box reveals name and phone, validates them and sends them for this request only', async () => {
    answer(() => Promise.resolve(new Blob(['%PDF'])));
    const user = userEvent.setup();
    await show('en');
    await user.click(await screen.findByRole('checkbox', { name: /Add my name and phone/ }));
    expect(screen.getByText('This information is neither saved nor kept.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Generate the PDF' }));
    expect((await screen.findAllByText('Enter your name.')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Enter your phone number.').length).toBeGreaterThan(0);
    expect(api.apiRequest.mock.calls.some(([p]) => p.endsWith('/summary'))).toBe(false);
    await user.type(screen.getByLabelText('Name'), 'Lea Martin');
    await user.type(screen.getByLabelText('Phone'), '+33 6 12 34 56 78');
    await user.click(screen.getByRole('button', { name: 'Generate the PDF' }));
    await screen.findByRole('heading', { name: 'Your summary is ready' });
    expect(summaryBody()).toMatchObject({
      owner: { name: 'Lea Martin', phone: '+33 6 12 34 56 78' },
    });
  });

  it('[US-059] says in words when the limit is reached (429) and keeps the form filled', async () => {
    answer(() =>
      Promise.reject(
        new ApiClientError({
          status: 429,
          code: 'RATE_LIMITED',
          messageKey: 'rateLimited',
          retryAfterSeconds: 600,
        }),
      ),
    );
    const user = userEvent.setup();
    await show('en');
    await user.click(await screen.findByRole('button', { name: 'Generate the PDF' }));
    expect(
      await screen.findByText('You have reached the generation limit. Try again in 10 minutes.'),
    ).toBeTruthy();
    expect(
      screen
        .getAllByRole('checkbox')
        .slice(0, 7)
        .every((b) => (b as HTMLInputElement).checked),
    ).toBe(true);
  });

  it('[US-059] says in words when the service is unavailable (503)', async () => {
    answer(() =>
      Promise.reject(
        new ApiClientError({ status: 503, code: 'SERVICE_UNAVAILABLE', messageKey: 'unavailable' }),
      ),
    );
    const user = userEvent.setup();
    await show('en');
    await user.click(await screen.findByRole('button', { name: 'Generate the PDF' }));
    expect(
      await screen.findByText('The service is temporarily unavailable. Try again in a moment.'),
    ).toBeTruthy();
  });

  it('[NFR-022] has no axe violation in English and French', async () => {
    answer(() => Promise.resolve(new Blob(['x'])));
    const { container, unmount } = await show('en');
    await screen.findByRole('heading', { level: 1 });
    expect(violations(await axe(container))).toEqual([]);
    unmount();
    const fr = await show('fr');
    await screen.findByRole('heading', { level: 1, name: 'Résumé de santé' });
    expect(violations(await axe(fr.container))).toEqual([]);
  });
});
