import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { initI18n } from '../i18n/index.ts';
import { RecordFormPage } from './RecordFormPage.tsx';

interface Init {
  method?: string;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
}
const api = vi.hoisted(() => ({
  apiRequest: vi.fn<(path: string, init?: Init) => Promise<unknown>>(),
}));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const REC = '01HZZZZZZZZZZZZZZZZZZZZZZR';
const SERIES = '01HZZZZZZZZZZZZZZZZZZZZZZS';
const TZ = 'Europe/Paris';

function offset(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
}

const PREFS = {
  displayName: 'Lea',
  language: 'en',
  timeZone: TZ,
  homeCountry: 'FR',
  notify: {
    emailReminders: true,
    sendTime: '09:00',
    defaultLeadDays: [7, 0],
    weeklyDigest: false,
    importReadyEmails: true,
  },
  version: 3,
};
const petDetail = (species: string, status = 'active'): object => ({
  pet: {
    petId: PET,
    name: 'Rex',
    species,
    status,
    createdAt: '2026-01-01T10:00:00Z',
    updatedAt: '2026-01-01T10:00:00Z',
    version: 1,
  },
});
const savedRecord = (extra: object = {}): object => ({
  recordId: REC,
  petId: PET,
  category: 'vaccination',
  date: offset(-1),
  origin: { type: 'manual' },
  documents: [],
  linkedReminders: [],
  warnings: [],
  createdAt: '2026-01-01T10:00:00Z',
  updatedAt: '2026-01-01T10:00:00Z',
  version: 2,
  valences: ['distemper'],
  product: 'Nobivac',
  ...extra,
});

let species: string;
let petStatus: string;
let stored: object;
let writeError: Error | null;
let contactsList: object;

beforeEach(() => {
  species = 'dog';
  petStatus = 'active';
  stored = savedRecord();
  writeError = null;
  contactsList = {};
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation((path: string, init?: Init) => {
    if (path === '/v1/me/preferences') return Promise.resolve(PREFS);
    if (path === '/v1/contacts') return Promise.resolve(contactsList);
    if (path === `/v1/pets/${PET}`) return Promise.resolve(petDetail(species, petStatus));
    if (path === `/v1/pets/${PET}/records` && init?.method === 'POST') {
      return writeError ? Promise.reject(writeError) : Promise.resolve(stored);
    }
    if (path === `/v1/pets/${PET}/records/${REC}` && init?.method === 'PATCH') {
      return writeError ? Promise.reject(writeError) : Promise.resolve(stored);
    }
    if (path === `/v1/pets/${PET}/records/${REC}`) return Promise.resolve(stored);
    return Promise.resolve({});
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

async function renderPage(
  path = `/app/pets/${PET}/records/new`,
  state?: unknown,
): Promise<ReturnType<typeof render>> {
  const i18n = await initI18n({ lng: 'en' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[{ pathname: path, state }]}>
          <Routes>
            <Route path="/app/pets/:petId/records/new" element={<RecordFormPage />} />
            <Route path="/app/pets/:petId/records/:recordId/edit" element={<RecordFormPage />} />
            <Route path="/app/pets/:petId/records/:recordId" element={<p>detail page</p>} />
            <Route path="/app/pets/:petId/records" element={<p>timeline page</p>} />
            <Route path="/app/reminders/new" element={<p>reminder form</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

const writes = (method: string): Init[] =>
  api.apiRequest.mock.calls.filter(([, i]) => i?.method === method).map(([, i]) => i ?? {});

async function pickCategory(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
): Promise<void> {
  await user.selectOptions(await screen.findByLabelText('Category'), label);
}

describe('RecordFormPage vaccination', () => {
  it('[US-024] [FR-062] offers the species valences only and flags the missing ones', async () => {
    species = 'cat';
    const user = userEvent.setup();
    await renderPage();
    expect(await screen.findByLabelText('Panleukopenia')).toBeInTheDocument();
    expect(screen.queryByLabelText('Leptospirosis')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveFocus();
    expect(writes('POST')).toHaveLength(0);
  });

  it('[US-024] [FR-065] proposes the booster on by default with 60/30/7 for rabies, sent with the create', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByLabelText('Rabies'));
    fireEvent.change(screen.getByLabelText('Valid until (optional)'), {
      target: { value: offset(300) },
    });
    expect(await screen.findByRole('switch', { name: 'Remind me of the booster' })).toBeChecked();
    expect(screen.getByLabelText('60 days before')).toBeChecked();
    expect(screen.getByLabelText('30 days before')).toBeChecked();
    expect(screen.getByLabelText('7 days before')).toBeChecked();
    expect(screen.getByLabelText('3 days before')).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    await screen.findByText('detail page');
    const post = writes('POST')[0];
    expect(post?.body?.booster).toMatchObject({
      dueDate: offset(300),
      leadDays: [60, 30, 7],
    });
    expect(post?.headers?.['idempotency-key']).toBeTruthy();
  });

  it('[US-024] [FR-065] proposes 30/7 for another valence and keeps the booster off when the date has passed', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByLabelText('Distemper'));
    fireEvent.change(screen.getByLabelText('Valid until (optional)'), {
      target: { value: offset(-1) },
    });
    const toggle = await screen.findByRole('switch', { name: 'Remind me of the booster' });
    expect(toggle).not.toBeChecked();
    expect(screen.getByText(/This date has passed/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Valid until (optional)'), {
      target: { value: offset(200) },
    });
    expect(screen.getByRole('switch', { name: 'Remind me of the booster' })).toBeChecked();
    expect(screen.getByLabelText('60 days before')).not.toBeChecked();
    expect(screen.getByLabelText('30 days before')).toBeChecked();
  });

  it('[US-025] [FR-063] shows the rabies classification only for rabies, without a provisional hint (009)', async () => {
    const user = userEvent.setup();
    await renderPage();
    expect(screen.queryByLabelText('Rabies classification')).not.toBeInTheDocument();
    await user.click(await screen.findByLabelText('Rabies'));
    const select = screen.getByLabelText('Rabies classification');
    expect(select).toHaveValue('');
    expect(screen.queryByText(/provisional/)).not.toBeInTheDocument();
  });

  it('[US-024] [FR-062] a future date offers a reminder or an appointment and sends nothing', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByLabelText('Distemper'));
    fireEvent.change(screen.getByLabelText(/^Date/), { target: { value: offset(10) } });
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    expect(await screen.findByText('This date is in the future')).toBeInTheDocument();
    expect(writes('POST')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Plan an appointment' }));
    expect(await screen.findByRole('radio', { name: 'Planned appointment' })).toBeChecked();
  });

  it('[US-024] [FR-062] "Create a reminder" opens the reminder form', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByLabelText('Distemper'));
    fireEvent.change(screen.getByLabelText(/^Date/), { target: { value: offset(10) } });
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    await user.click(await screen.findByRole('button', { name: 'Create a reminder' }));
    expect(await screen.findByText('reminder form')).toBeInTheDocument();
  });
});

describe('RecordFormPage antiparasitic', () => {
  it('[US-026] [FR-067] offers echinococcus for dogs only', async () => {
    const user = userEvent.setup();
    const view = await renderPage();
    await pickCategory(user, 'Antiparasitic');
    expect(screen.getByRole('option', { name: 'Echinococcus treatment' })).toBeInTheDocument();
    view.unmount();
    species = 'cat';
    await renderPage();
    await pickCategory(user, 'Antiparasitic');
    expect(
      screen.queryByRole('option', { name: 'Echinococcus treatment' }),
    ).not.toBeInTheDocument();
  });

  it('[US-026] [FR-067] [FR-069] requires time, vet and clinic and warns about an owner treatment before saving', async () => {
    const user = userEvent.setup();
    await renderPage();
    await pickCategory(user, 'Antiparasitic');
    await user.selectOptions(screen.getByLabelText(/^Type of treatment/), 'echinococcus');
    await user.selectOptions(screen.getByLabelText(/^Given by/), 'owner');
    expect(screen.getByText('Treatment given by you')).toBeInTheDocument();
    expect(screen.getByText(/Only an echinococcus treatment given by a vet/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getAllByRole('link').length).toBeGreaterThanOrEqual(3);
    expect(writes('POST')).toHaveLength(0);
  });

  it('[US-027] [FR-068] the recurrence is empty and unsuggested by default, leads follow the interval', async () => {
    const user = userEvent.setup();
    await renderPage();
    await pickCategory(user, 'Antiparasitic');
    const repeats = screen.getByLabelText('Repeat the treatment');
    expect(repeats).not.toBeChecked();
    await user.click(repeats);
    expect(screen.getByLabelText('Every')).toHaveValue('');
    await user.type(screen.getByLabelText('Every'), '3');
    await user.selectOptions(screen.getByLabelText('Unit'), 'days');
    expect(screen.getByLabelText('On the day')).toBeChecked();
    expect(screen.queryByLabelText('7 days before')).not.toBeInTheDocument();
  });

  it('[US-027] [FR-068] creates the treatment with its recurrence and reminder', async () => {
    const user = userEvent.setup();
    await renderPage();
    await pickCategory(user, 'Antiparasitic');
    await user.selectOptions(screen.getByLabelText(/^Type of treatment/), 'external');
    await user.selectOptions(screen.getByLabelText(/^Given by/), 'vet');
    await user.click(screen.getByLabelText('Repeat the treatment'));
    await user.type(screen.getByLabelText('Every'), '2');
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    await screen.findByText('detail page');
    const body = writes('POST')[0]?.body;
    expect(body?.recurrence).toEqual({ every: 2, unit: 'months' });
    expect(body?.reminder).toMatchObject({ leadDays: [7, 0] });
  });
});

describe('RecordFormPage medication', () => {
  it('[US-028] [FR-073] keeps the dosage verbatim, with DISC-5 next to it', async () => {
    const user = userEvent.setup();
    await renderPage();
    await pickCategory(user, 'Medication');
    await user.type(screen.getByLabelText(/^Medication/), 'Metacam');
    const dosage = '  1/2 tablet\nTWICE  daily ';
    fireEvent.change(screen.getByLabelText(/^Dosage as prescribed/), { target: { value: dosage } });
    expect(
      screen.getByText(
        'Dosage as prescribed by your vet. Truffe does not check or calculate doses.',
      ),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^First day/), { target: { value: offset(0) } });
    await user.type(screen.getByLabelText('Number of days'), '5');
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    await screen.findByText('detail page');
    const body = writes('POST')[0]?.body;
    expect(body?.dosageText).toBe(dosage);
    expect(body?.schedule).toEqual({ kind: 'times', times: ['08:00'] });
    expect(body?.end).toEqual({ type: 'days', count: 5 });
    expect(body?.doseEmails).toBe(false);
  });

  it('[US-028] [FR-070] supports the three schedule kinds', async () => {
    const user = userEvent.setup();
    await renderPage();
    await pickCategory(user, 'Medication');
    await user.click(screen.getByLabelText('Every few hours'));
    expect(screen.getByLabelText('Every (hours)')).toBeInTheDocument();
    await user.click(screen.getByLabelText('On given weekdays'));
    expect(screen.getByLabelText('Monday')).toBeInTheDocument();
    await user.click(screen.getByLabelText('At fixed times'));
    await user.click(screen.getByRole('button', { name: 'Add a time' }));
    expect(screen.getAllByLabelText(/^Times \d/)).toHaveLength(2);
  });

  it('[US-028] [FR-070] flags two doses less than 30 minutes apart', async () => {
    const user = userEvent.setup();
    await renderPage();
    await pickCategory(user, 'Medication');
    await user.type(screen.getByLabelText(/^Medication/), 'X');
    fireEvent.change(screen.getByLabelText(/^Dosage as prescribed/), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText(/^First day/), { target: { value: offset(0) } });
    await user.type(screen.getByLabelText('Number of days'), '2');
    await user.click(screen.getByRole('button', { name: 'Add a time' }));
    fireEvent.change(screen.getByLabelText('Times 2'), { target: { value: '08:10' } });
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(writes('POST')).toHaveLength(0);
  });
});

describe('RecordFormPage visit and condition', () => {
  it('[US-029] [FR-076] a planned appointment requires a time and proposes 1 day before', async () => {
    const user = userEvent.setup();
    await renderPage();
    await pickCategory(user, 'Vet visit');
    await user.click(screen.getByRole('radio', { name: 'Planned appointment' }));
    expect(screen.getByLabelText('1 day before')).toBeChecked();
    await user.selectOptions(screen.getByLabelText(/^Type of visit/), 'check_up');
    fireEvent.change(screen.getByLabelText(/^Date/), { target: { value: offset(7) } });
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Time/), { target: { value: '10:30' } });
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    await screen.findByText('detail page');
    expect(writes('POST')[0]?.body).toMatchObject({
      status: 'planned',
      time: '10:30',
      reminder: { leadDays: [1] },
    });
  });

  it('[US-029] [FR-078] [FR-079] captures a condition with a partial since date, as typed', async () => {
    const user = userEvent.setup();
    await renderPage();
    await pickCategory(user, 'Health condition');
    await user.type(screen.getByLabelText(/^Name/), 'Pollen');
    await user.selectOptions(screen.getByLabelText(/^Type/), 'allergy');
    await user.type(screen.getByLabelText(/^Since/), '2023-04');
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    await screen.findByText('detail page');
    expect(writes('POST')[0]?.body).toEqual({
      category: 'condition',
      name: 'Pollen',
      conditionType: 'allergy',
      status: 'active',
      since: '2023-04',
    });
  });

  it('[US-029] [FR-078] refuses an invalid since date', async () => {
    const user = userEvent.setup();
    await renderPage();
    await pickCategory(user, 'Health condition');
    await user.type(screen.getByLabelText(/^Name/), 'Pollen');
    await user.selectOptions(screen.getByLabelText(/^Type/), 'allergy');
    await user.type(screen.getByLabelText(/^Since/), '2023-13');
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(writes('POST')).toHaveLength(0);
  });
});

describe('RecordFormPage prefill (004, CL-18)', () => {
  const prefill = (reminderSeriesId?: string): object => ({
    prefill: {
      petId: PET,
      category: 'antiparasitic',
      date: offset(-1),
      title: 'Deworming',
      ...(reminderSeriesId ? { reminderSeriesId } : {}),
    },
  });

  it('[FR-093] prefills category, date and product, and still offers the recurrence without a reminder series', async () => {
    await renderPage(`/app/pets/${PET}/records/new`, prefill());
    expect(await screen.findByLabelText('Category')).toHaveValue('antiparasitic');
    expect(screen.getByLabelText(/^Date/)).toHaveValue(offset(-1));
    expect(screen.getByLabelText('Product')).toHaveValue('Deworming');
    expect(screen.getByLabelText('Repeat the treatment')).toBeInTheDocument();
  });

  it('[FR-093] hides the recurrence when the prefill names a recurring series', async () => {
    await renderPage(`/app/pets/${PET}/records/new`, prefill(SERIES));
    expect(await screen.findByLabelText('Product')).toHaveValue('Deworming');
    expect(screen.queryByLabelText('Repeat the treatment')).not.toBeInTheDocument();
    expect(screen.getByText(/The reminder already exists/)).toBeInTheDocument();
  });

  it('[FR-093] hides the booster proposal for a vaccination prefill with a series', async () => {
    const user = userEvent.setup();
    await renderPage(`/app/pets/${PET}/records/new`, {
      prefill: {
        petId: PET,
        category: 'vaccination',
        date: offset(-1),
        title: 'Rabies',
        reminderSeriesId: SERIES,
      },
    });
    await user.click(await screen.findByLabelText('Distemper'));
    fireEvent.change(screen.getByLabelText('Valid until (optional)'), {
      target: { value: offset(200) },
    });
    expect(
      screen.queryByRole('switch', { name: 'Remind me of the booster' }),
    ).not.toBeInTheDocument();
  });
});

describe('RecordFormPage edit and conflict', () => {
  const editPath = `/app/pets/${PET}/records/${REC}/edit`;

  it('[FR-213] sends only the changed fields with If-Match', async () => {
    const user = userEvent.setup();
    await renderPage(editPath);
    const product = await screen.findByLabelText('Vaccine');
    expect(product).toHaveValue('Nobivac');
    await user.clear(product);
    await user.type(product, 'Eurican');
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    await screen.findByText('detail page');
    const patch = writes('PATCH')[0];
    expect(patch?.body).toEqual({ category: 'vaccination', product: 'Eurican' });
    expect(patch?.headers?.['if-match']).toBe('"v2"');
  });

  it('[FR-213] a conflict opens the dialog, Overwrite resends with the current version', async () => {
    const user = userEvent.setup();
    writeError = new ApiClientError({
      status: 409,
      code: 'VERSION_CONFLICT',
      messageKey: 'errors:versionConflict',
      details: { current: savedRecord({ product: 'Other', version: 5 }) },
    });
    await renderPage(editPath);
    const product = await screen.findByLabelText('Vaccine');
    await user.clear(product);
    await user.type(product, 'Eurican');
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('This record changed on another device')).toBeInTheDocument();
    expect(within(dialog).getByText('Eurican')).toBeInTheDocument();
    expect(within(dialog).getByText('Other')).toBeInTheDocument();
    writeError = null;
    await user.click(within(dialog).getByRole('button', { name: 'Overwrite' }));
    await screen.findByText('detail page');
    const patches = writes('PATCH');
    expect(patches).toHaveLength(2);
    expect(patches[1]?.headers?.['if-match']).toBe('"v5"');
  });

  it('[FR-213] Reload discards my changes and shows the current record', async () => {
    const user = userEvent.setup();
    writeError = new ApiClientError({
      status: 409,
      code: 'VERSION_CONFLICT',
      messageKey: 'errors:versionConflict',
      details: { current: savedRecord({ product: 'Other', version: 5 }) },
    });
    await renderPage(editPath);
    const product = await screen.findByLabelText('Vaccine');
    await user.clear(product);
    await user.type(product, 'Eurican');
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    const dialog = await screen.findByRole('dialog');
    stored = savedRecord({ product: 'Other', version: 5 });
    await user.click(within(dialog).getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Vaccine')).toHaveValue('Other');
    });
  });

  it('[FR-062] an archived pet makes the form read-only', async () => {
    petStatus = 'deceased';
    await renderPage();
    expect(await screen.findByText(/records are read-only/)).toBeInTheDocument();
  });
});

describe('RecordFormPage accessibility', () => {
  it('[NFR-022] has no axe violation on the vaccination and medication forms', async () => {
    const user = userEvent.setup();
    const view = await renderPage();
    await screen.findByLabelText('Distemper');
    expect(await axe(view.container)).toHaveNoViolations();
    await pickCategory(user, 'Medication');
    expect(await axe(view.container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    await screen.findByRole('alert');
    expect(await axe(view.container)).toHaveNoViolations();
  });
});

describe('RecordFormPage vet contact (006, FR-176)', () => {
  const C1 = '01JAAAAAAAAAAAAAAAAAAAAA01';
  const contactItem = {
    contactId: C1,
    clinicName: 'Clinique du Parc',
    vetName: 'Dr Martin',
    emergency: false,
    primaryForPetIds: [],
    createdAt: '2026-01-01T10:00:00Z',
    updatedAt: '2026-01-01T10:00:00Z',
    version: 1,
  };

  it('[US-058] [FR-176] picking a contact fills vet and clinic and sends vetContactId on create', async () => {
    contactsList = { items: [contactItem] };
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByLabelText('Distemper'));
    const picker = await screen.findByLabelText('Saved contact');
    await waitFor(() => {
      expect(picker).toBeEnabled();
    });
    await user.selectOptions(picker, 'Clinique du Parc – Dr Martin');
    expect(screen.getByLabelText('Vet')).toHaveValue('Dr Martin');
    expect(screen.getByLabelText('Clinic')).toHaveValue('Clinique du Parc');
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    await screen.findByText('detail page');
    expect(writes('POST')[0]?.body).toMatchObject({
      category: 'vaccination',
      vetContactId: C1,
      vetName: 'Dr Martin',
      clinic: 'Clinique du Parc',
    });
  });

  it('[US-058] [FR-176] removing the contact on an edit clears vetContactId with null', async () => {
    contactsList = { items: [contactItem] };
    stored = savedRecord({ vetContactId: C1, vetName: 'Dr Martin', clinic: 'Clinique du Parc' });
    const user = userEvent.setup();
    await renderPage(`/app/pets/${PET}/records/${REC}/edit`);
    const picker = await screen.findByLabelText('Saved contact');
    await waitFor(() => {
      expect(picker).toHaveValue(C1);
    });
    await user.selectOptions(picker, 'No contact');
    await user.click(screen.getByRole('button', { name: 'Save the record' }));
    await screen.findByText('detail page');
    expect(writes('PATCH')[0]?.body).toEqual({ category: 'vaccination', vetContactId: null });
  });

  it('[US-058] [FR-176] the medication picker fills the prescriber', async () => {
    contactsList = { items: [contactItem] };
    const user = userEvent.setup();
    await renderPage();
    await pickCategory(user, 'Medication');
    const picker = await screen.findByLabelText('Saved contact');
    await waitFor(() => {
      expect(picker).toBeEnabled();
    });
    await user.selectOptions(picker, 'Clinique du Parc – Dr Martin');
    expect(screen.getByLabelText('Prescribed by')).toHaveValue('Dr Martin');
  });

  it('[US-058] [FR-176] a planned appointment (visit) offers the picker', async () => {
    contactsList = { items: [contactItem] };
    const user = userEvent.setup();
    await renderPage();
    await pickCategory(user, 'Vet visit');
    await user.click(await screen.findByLabelText('Planned appointment'));
    expect(await screen.findByLabelText('Saved contact')).toBeInTheDocument();
  });
});
