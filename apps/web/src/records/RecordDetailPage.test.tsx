import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { ApiClientError } from '../api/client.ts';
import { queryKeys } from '../api/queries.ts';
import { initI18n } from '../i18n/index.ts';
import { RecordDetailPage } from './RecordDetailPage.tsx';

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const REC = '01JAAAAAAAAAAAAAAAAAAAAA01';
const SERIES = '01JAAAAAAAAAAAAAAAAAAAAA02';

function record(extra: Record<string, unknown> = {}) {
  return {
    recordId: REC,
    petId: PET,
    category: 'vaccination',
    date: '2026-11-28',
    valences: ['rabies', 'other'],
    otherLabel: 'Coryza',
    product: 'Rabisin',
    manufacturer: 'Boehringer',
    batch: 'L123',
    validUntil: '2027-11-28',
    notes: 'Line one\nLine two',
    origin: { type: 'manual' },
    documents: [],
    linkedReminders: [],
    warnings: [],
    createdAt: '2026-11-28T10:00:00Z',
    updatedAt: '2026-11-29T10:00:00Z',
    version: 2,
    ...extra,
  };
}

function route(rec: unknown, readOnly = false) {
  api.apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
    if (path.includes('/doses')) {
      return Promise.resolve({
        recordId: REC,
        medication: 'Amoxicillin',
        dosageText: '1 tablet',
        today: '2026-12-25',
        items: [],
      });
    }
    if (path.includes('/records/')) {
      if (options?.method === 'DELETE') return Promise.resolve(undefined);
      return rec instanceof Error ? Promise.reject(rec) : Promise.resolve(rec);
    }
    return Promise.resolve({
      pet: { petId: PET, name: 'Rex', species: 'dog', status: 'active', version: 1 },
      derived: { readOnly, frenchCategoryApplicable: false },
      warnings: [],
    });
  });
}

function Where(): React.ReactElement {
  const l = useLocation();
  return <output data-testid="where">{l.pathname}</output>;
}

async function show(lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.session, {
    sub: 'u',
    status: 'active',
    language: lng,
    timeZone: 'Europe/Paris',
    mfaEnabled: true,
    createdAt: '2026-01-01T00:00:00Z',
    staffRoles: [],
    pendingAcceptances: [],
    mfaResetPending: false,
  });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/app/pets/${PET}/records/${REC}`]}>
          <Routes>
            <Route path="/app/pets/:petId/records/:recordId" element={<RecordDetailPage />} />
            <Route path="/app/pets/:petId/records" element={<Where />} />
          </Routes>
          <Where />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('RecordDetailPage', () => {
  it('[US-030] [FR-081] vaccination fields, notes and the manual origin line; axe clean', async () => {
    route(record());
    const { container } = await show();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Vaccination' }),
    ).toBeInTheDocument();
    const dl = container.querySelector('dl')!;
    expect(within(dl).getByText('Rabies, Other: Coryza')).toBeInTheDocument();
    expect(within(dl).getByText('Rabisin')).toHaveAttribute('translate', 'no');
    expect(within(dl).getByText('L123')).toBeInTheDocument();
    expect(dl.textContent).toContain('Line one');
    expect(container.textContent).toMatch(/Entered by you · created .*2026 · modified .*2026/);
    expect(screen.getByText('No reminder')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-030] [FR-081] [CL-13] an AI record shows its import line', async () => {
    route(
      record({
        origin: { type: 'ai-import', importId: SERIES, confirmedAt: '2026-11-28T09:00:00Z' },
      }),
    );
    await show();
    expect(await screen.findByText(/Imported with AI, confirmed by you on/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'View source document' })).toBeNull();
  });

  it('[FR-073] [FR-079] medication: dosage verbatim with DISC-5 next to it; condition fields only displayed', async () => {
    route(
      record({
        category: 'medication',
        medication: 'Metacam',
        dosageText: '0,5 ml  /  jour  (matin)',
        start: '2026-11-28',
        end: { type: 'days', count: 10 },
        notes: undefined,
      }),
    );
    const { container } = await show();
    const dosage = await screen.findByText(
      (_, el) =>
        el?.textContent === '0,5 ml  /  jour  (matin)' && el.className === 'records-dosage',
    );
    expect(dosage).toHaveAttribute('translate', 'no');
    const notice = screen.getByRole('complementary', { name: 'Dosage' });
    expect(notice).toHaveTextContent('Truffe does not check or calculate doses');
    expect(dosage.parentElement).toBe(notice.parentElement);
    expect(screen.getByText('For 10 days')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-079] a condition is shown as entered, with no interpretation', async () => {
    route(
      record({
        category: 'condition',
        name: 'Chicken allergy',
        conditionType: 'allergy',
        status: 'active',
        since: '2024-03',
      }),
    );
    await show();
    expect(await screen.findByText('Chicken allergy')).toHaveAttribute('translate', 'no');
    expect(screen.getByText('Allergy')).toBeInTheDocument();
    expect(screen.getByText(/since March 2024/i)).toBeInTheDocument();
  });

  it('[US-030] linked reminders are listed with their state and the next date', async () => {
    route(
      record({
        linkedReminders: [
          {
            seriesId: SERIES,
            kind: 'reminder',
            state: 'active',
            managed: false,
            nextDueDate: '2027-11-14',
          },
        ],
      }),
    );
    await show();
    const item = (await screen.findAllByRole('listitem'))[0]!;
    expect(item).toHaveTextContent('Reminder');
    expect(item).toHaveTextContent('Active');
    expect(item).toHaveTextContent(/Next due on .*2027/);
    expect(screen.getByRole('link', { name: 'Open in the calendar' })).toHaveAttribute(
      'href',
      '/app/calendar',
    );
  });

  it('[FR-063] the echinococcus owner warning is shown', async () => {
    route(
      record({
        category: 'antiparasitic',
        type: 'echinococcus',
        warnings: ['echinococcus_owner_not_counted'],
      }),
    );
    await show();
    expect(await screen.findByText('Treatment given by you')).toBeInTheDocument();
  });

  it('[US-030] [FR-082] Edit links to the form; Delete confirms, deletes and goes back to the timeline', async () => {
    route(record());
    const user = userEvent.setup();
    await show();
    expect(await screen.findByRole('link', { name: 'Edit' })).toHaveAttribute(
      'href',
      `/app/pets/${PET}/records/${REC}/edit`,
    );
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('dialog', { name: 'Delete this record?' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete the record' }));
    await waitFor(() => {
      expect(screen.getAllByTestId('where')[0]).toHaveTextContent(`/app/pets/${PET}/records`);
    });
    const del = (api.apiRequest.mock.calls as [string, { method?: string }?][]).find(
      (c) => c[1]?.method === 'DELETE',
    );
    expect(del?.[0]).toBe(`/v1/pets/${PET}/records/${REC}`);
  });

  it('[FR-082] a read-only pet offers neither edit nor delete', async () => {
    route(record(), true);
    await show();
    await screen.findByRole('heading', { level: 1, name: 'Vaccination' });
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.getByText(/read-only/)).toBeInTheDocument();
  });

  it('[US-030] an unknown record shows "cannot be found"; another failure offers a retry', async () => {
    route(new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'errors.notFound' }));
    const { unmount } = await show();
    expect(await screen.findByText('This record cannot be found.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the health record' })).toBeInTheDocument();
    unmount();
    route(new Error('boom'));
    await show();
    expect(
      await screen.findByText('The record could not be loaded. Try again.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('[US-030] shows a skeleton while loading and French wording', async () => {
    route(record());
    await show('fr');
    expect(screen.getByText('Chargement de l’entrée…')).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Vaccination' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Modifier' })).toBeInTheDocument();
  });

  describe('[FR-063] [US-025] [CL-04] rabies classification labels', () => {
    const cls = (value: string, source: 'user' | 'computed') =>
      record({ rabiesClassification: { value, source, provisional: true } });

    it.each([
      ['booster', 'Booster (computed)'],
      ['primary', 'Primary vaccination (computed)'],
    ])('computed %s shows "%s"', async (value, text) => {
      route(cls(value, 'computed'));
      await show();
      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(screen.queryByText(/valid until/)).toBeNull();
    });

    it('computed unknown shows the label and the prompt linking to the vaccinations; axe clean', async () => {
      route(cls('unknown', 'computed'));
      const { container } = await show();
      expect(await screen.findByText(/Classification unknown \(computed\)/)).toBeInTheDocument();
      expect(
        screen.getByText(/Enter the "valid until" date of the previous rabies/),
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open the vaccinations' })).toHaveAttribute(
        'href',
        `/app/pets/${PET}/records?categories=vaccination`,
      );
      expect(await axe(container)).toHaveNoViolations();
    });

    it('user value shows "<label> · classification set by you"', async () => {
      route(cls('primary_dose_1', 'user'));
      await show();
      expect(
        await screen.findByText('Primary vaccination, dose 1 · classification set by you'),
      ).toBeInTheDocument();
    });
  });
});

// ---------------------------------------------------------------------------
// 006 T020: documents section, vet contact card
// ---------------------------------------------------------------------------
describe('RecordDetailPage documents and vet contact (006)', () => {
  const DOC1 = '01JAAAAAAAAAAAAAAAAAAAAA11';
  const DOC2 = '01JAAAAAAAAAAAAAAAAAAAAA12';
  const linkPath = (docId: string): string => `/v1/pets/${PET}/records/${REC}/documents/${docId}`;
  const linked = {
    docId: DOC1,
    title: 'Vaccination card',
    docType: 'vaccination_record',
    docDate: '2026-11-20',
    status: 'available',
  };
  const available = (docId: string, title: string) => ({
    docId,
    title,
    docType: 'invoice',
    petIds: [PET],
    status: 'available',
    createdAt: '2026-11-28T10:00:00Z',
    updatedAt: '2026-11-28T10:00:00Z',
    version: 1,
  });

  function routeDocs(rec: unknown, vault: unknown[] = []): void {
    route(rec);
    const base = api.apiRequest.getMockImplementation()!;
    api.apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
      if (
        path.includes('/documents/') &&
        (options?.method === 'PUT' || options?.method === 'DELETE')
      ) {
        return Promise.resolve(
          options.method === 'PUT' ? { docId: path.split('/').pop() } : undefined,
        );
      }
      if (path.startsWith('/v1/documents/usage')) {
        return Promise.resolve({ usedBytes: 0, quotaBytes: 500 * 1_048_576 });
      }
      if (path.startsWith('/v1/documents')) return Promise.resolve({ items: vault });
      if (path.startsWith('/v1/pets?') || path === '/v1/pets') {
        return Promise.resolve({
          items: [
            {
              petId: PET,
              name: 'Rex',
              species: 'dog',
              status: 'active',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          ],
          limits: { activePets: 1, maxActivePets: 5 },
        });
      }
      return base(path, options) as unknown;
    });
  }
  const calls = (method: string): string[] =>
    api.apiRequest.mock.calls
      .filter(([, o]) => (o as { method?: string } | undefined)?.method === method)
      .map(([p]) => p as string);

  afterEach(() => {
    vi.useRealTimers();
  });

  it('[US-043] [FR-117] (CL-10) lists the linked documents with their type and date; empty state otherwise; axe clean', async () => {
    routeDocs(record({ documents: [linked] }));
    const { container } = await show();
    const link = await screen.findByRole('link', { name: 'Vaccination card' });
    expect(link).toHaveAttribute('href', `/app/documents/${DOC1}`);
    expect(link.closest('li')).toHaveTextContent('Vaccination record');
    expect(screen.getByRole('button', { name: 'Unlink “Vaccination card”' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-043] [FR-117] no document: "No linked documents." and both actions', async () => {
    routeDocs(record());
    await show();
    expect(await screen.findByText('No linked documents.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Link a document' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload and link' })).toBeInTheDocument();
  });

  it('[US-043] [FR-117] (CL-10) "Link a document" picks from the vault and links it with PUT', async () => {
    routeDocs(record(), [available(DOC2, 'Invoice June')]);
    const user = userEvent.setup();
    await show();
    await user.click(await screen.findByRole('button', { name: 'Link a document' }));
    await user.click(await screen.findByRole('button', { name: /Invoice June/ }));
    await waitFor(() => {
      expect(calls('PUT')).toEqual([linkPath(DOC2)]);
    });
    expect(await screen.findByText('Document linked to the entry.')).toBeInTheDocument();
  });

  it('[US-043] [FR-117] (CL-10) a 21st link shows the limit message', async () => {
    routeDocs(record(), [available(DOC2, 'Invoice June')]);
    const base = api.apiRequest.getMockImplementation()!;
    api.apiRequest.mockImplementation((path: string, options?: { method?: string }) =>
      options?.method === 'PUT'
        ? Promise.reject(
            new ApiClientError({
              status: 409,
              code: 'LIMIT_REACHED',
              messageKey: 'errors.limit',
              details: { limit: 'links_per_record' },
            }),
          )
        : (base(path, options) as unknown),
    );
    const user = userEvent.setup();
    await show();
    await user.click(await screen.findByRole('button', { name: 'Link a document' }));
    await user.click(await screen.findByRole('button', { name: /Invoice June/ }));
    expect(
      await screen.findByText('This entry already has 20 linked documents.'),
    ).toBeInTheDocument();
  });

  it('[US-043] [FR-117] (CL-10) unlink needs no confirmation and Undo links the document again', async () => {
    routeDocs(record({ documents: [linked] }));
    const user = userEvent.setup();
    await show();
    await user.click(await screen.findByRole('button', { name: 'Unlink “Vaccination card”' }));
    await waitFor(() => {
      expect(calls('DELETE')).toEqual([linkPath(DOC1)]);
    });
    expect(await screen.findByText('Document unlinked from the entry.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(calls('PUT')).toEqual([linkPath(DOC1)]);
    });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('[US-043] [FR-117] (CL-10) the undo offer ends after 10 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routeDocs(record({ documents: [linked] }));
    await show();
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink “Vaccination card”' }));
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(9_000);
    });
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1_500);
    });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('[US-043] [FR-117] an archived pet shows the documents without link actions', async () => {
    routeDocs(record({ documents: [linked] }));
    route(record({ documents: [linked] }), true);
    await show();
    expect(await screen.findByRole('link', { name: 'Vaccination card' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Link a document' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Unlink/ })).toBeNull();
  });

  it('[US-043] [FR-117] "Upload and link" opens the upload dialog for this pet', async () => {
    routeDocs(record());
    const user = userEvent.setup();
    await show();
    await user.click(await screen.findByRole('button', { name: 'Upload and link' }));
    const dialog = await screen.findByRole('dialog', { name: 'Upload a document and link it' });
    expect(await within(dialog).findByRole('checkbox', { name: 'Rex' })).toBeChecked();
  });

  it('[US-058] [FR-175] [FR-176] the vet card shows the contact with call and email actions', async () => {
    routeDocs(
      record({
        vetContact: {
          contactId: '01JAAAAAAAAAAAAAAAAAAAAA21',
          clinicName: 'Clinique du Parc',
          vetName: 'Dr Martin',
          phoneE164: '+33478000000',
          email: 'clinique@example.org',
          emergency: true,
        },
      }),
    );
    const { container } = await show();
    const card = (
      await screen.findByRole('heading', { name: 'Clinique du Parc – Dr Martin' })
    ).closest('article')!;
    expect(within(card).getByText('Emergency')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: /Call/ })).toHaveAttribute(
      'href',
      'tel:+33478000000',
    );
    expect(within(card).getByRole('link', { name: /Email/ })).toHaveAttribute(
      'href',
      'mailto:clinique@example.org',
    );
    expect(within(card).getByRole('link', { name: 'View contact' })).toHaveAttribute(
      'href',
      '/app/contacts/01JAAAAAAAAAAAAAAAAAAAAA21',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-058] [FR-176] a deleted contact (no vetContact) shows no vet card', async () => {
    routeDocs(record({ vetName: 'Dr Martin' }));
    await show();
    await screen.findByText('No reminder');
    expect(screen.queryByRole('heading', { name: 'Vet', level: 2 })).toBeNull();
  });

  it('[US-049] [FR-147] imported active course without dose reminders links to the reminder proposals', async () => {
    const IMP = '01JIIIIIIIIIIIIIIIIIIIIIII';
    route(
      record({
        category: 'medication',
        origin: { type: 'ai-import', importId: IMP },
        course: { state: 'active' },
      }),
    );
    await show();
    expect(await screen.findByRole('link', { name: 'Dose reminders not set' })).toHaveAttribute(
      'href',
      `/app/imports/${IMP}/reminders`,
    );
  });

  it('[US-049] manual record: no dose reminders hint', async () => {
    route(record({ category: 'medication', course: { state: 'active' } }));
    await show();
    await screen.findByRole('heading', { level: 2, name: 'Linked reminders' });
    expect(screen.queryByRole('link', { name: 'Dose reminders not set' })).not.toBeInTheDocument();
  });
});
