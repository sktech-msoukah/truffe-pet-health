// Vet contacts with mocked network [US-058] [FR-174] [FR-175] [FR-176] [NFR-022] [NFR-023] [NFR-024] (CL-14, CL-15,
// CL-16, CL-19): the list (emergency first, empty state), adding a vet with a primary vet and the pet profile card,
// invalid email and phone, edit with the 409 conflict dialog, delete (record text stays), the primary vet choice, the
// vet picker of the record forms, and the tap links (`tel:`, `mailto:`, maps per platform) with 44 px targets on a
// mobile viewport. FR and EN, axe (WCAG 2.1 A/AA) at 320 px and desktop (project matrix). Synthetic data only.
import type { Locator, Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import {
  acceptContacts,
  addContacts,
  cid,
  contactView,
  installContactsApi,
} from './fixtures/contacts-api.ts';
import { recordBase, rid, shiftDay, type HealthWrite } from './fixtures/health-api.ts';
import { addPets, signInWithHealth, type HealthSession } from './fixtures/health-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

async function setup(
  page: Page,
  backend: Parameters<typeof signInWithHealth>[1],
  lang: Lang = 'en',
) {
  const session = await signInWithHealth(page, backend, lang);
  const contacts = await installContactsApi(page);
  const [rex, miso] = addPets(session, 2);
  const harness = acceptContacts(contacts, 50, {
    creates: [],
    onPrimary: (petId, contactId) => {
      const pet = session.pets.pets.find((p) => p.petId === petId);
      if (!pet) return;
      pet.version += 1;
      if (contactId) pet.primaryVetContactId = contactId;
      else delete pet.primaryVetContactId;
    },
  });
  return { session, contacts, harness, rexId: rex?.petId ?? '', misoId: miso?.petId ?? '' };
}

const field = (page: Page, name: string): Locator => page.locator(`#contact-${name}`);

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  const t = (key: string, params?: Record<string, string | number>): string =>
    tr(lang, 'contacts', key, params);

  test.describe(`[US-058] contacts list (${lang})`, () => {
    test(`[US-058] [FR-174] no contact: the empty state offers to add a vet (${lang})`, async ({
      page,
      backend,
    }) => {
      await setup(page, backend, lang);
      await page.goto('/app/contacts');
      await expect(page.getByRole('heading', { level: 1, name: t('title') })).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: t('empty.title') })).toBeVisible();
      await expect(page.getByRole('link', { name: t('empty.cta') })).toHaveAttribute(
        'href',
        '/app/contacts/new',
      );
      await checkPage(page);
    });

    test(`[US-058] [FR-174] emergency clinics come first, then name order; badges and tap actions show (${lang})`, async ({
      page,
      backend,
    }) => {
      const { contacts, rexId } = await setup(page, backend, lang);
      addContacts(
        contacts,
        contactView(1, { clinicName: 'Clinique Zèbre', vetName: undefined }),
        contactView(2, { clinicName: 'Urgences Vet 24h', vetName: undefined, emergency: true }),
        contactView(3, {
          clinicName: 'Clinique Alpha',
          vetName: undefined,
          primaryForPetIds: [rexId],
          address: undefined,
        }),
      );
      await page.goto('/app/contacts');
      const rows = page.locator('ul.contacts-list > li');
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(0)).toContainText('Urgences Vet 24h');
      await expect(rows.nth(0)).toContainText(t('emergency.badge'));
      await expect(rows.nth(1)).toContainText('Clinique Alpha');
      await expect(rows.nth(1)).toContainText(t('primary.badge'));
      await expect(rows.nth(2)).toContainText('Clinique Zèbre');
      await expect(
        rows.nth(0).getByRole('link', { name: t('open', { name: 'Urgences Vet 24h' }) }),
      ).toHaveAttribute('href', `/app/contacts/${cid(2)}`);
      await expect(rows.nth(0).locator('a[href^="tel:"]')).toHaveAttribute(
        'href',
        'tel:+33478000000',
      );
      // A contact without address has no maps action.
      await expect(rows.nth(1).locator('.contacts-actions li')).toHaveCount(2);
      await checkPage(page);
    });

    test(`[US-058] [FR-174] the add form validates the name, the phone, the email and the website on the fields (${lang})`, async ({
      page,
      backend,
    }) => {
      const { harness } = await setup(page, backend, lang);
      await page.goto('/app/contacts/new');
      const save = page.getByRole('button', { name: t('form.save') });
      await save.click();
      await expect(
        page.locator('.ui-field__error').filter({ hasText: t('validation.nameRequired') }),
      ).toBeVisible();
      await field(page, 'clinicName').fill('Clinique du Parc');
      await page.getByLabel(t('field.phone')).fill('abc');
      await page.getByLabel(t('field.email')).fill('pas-un-email');
      await page.getByLabel(t('field.website')).fill('ftp://parc.example.com');
      await save.click();
      await expect(
        page.locator('.ui-field__error').filter({ hasText: t('validation.invalidPhone') }),
      ).toBeVisible();
      await expect(
        page.locator('.ui-field__error').filter({ hasText: t('validation.invalidEmail') }),
      ).toBeVisible();
      await expect(
        page.locator('.ui-field__error').filter({ hasText: t('validation.invalidUrl') }),
      ).toBeVisible();
      await expect(page.getByRole('alert').first()).toBeVisible();
      await checkPage(page);
      expect(harness.creates).toEqual([]);
    });
  });
}

test.describe('[US-058] [FR-174] add, edit, delete', () => {
  test('[US-058] [FR-174] adding a vet with a primary vet sends the body with an Idempotency-Key and the pet profile shows the card', async ({
    page,
    backend,
  }) => {
    const { contacts, harness, rexId } = await setup(page, backend);
    await page.goto('/app/contacts/new');
    await field(page, 'clinicName').fill('Clinique du Parc');
    await field(page, 'vetName').fill('Dr Durand');
    await page.getByLabel('Phone').fill('04 78 12 34 56');
    await page.getByLabel('Email').fill('accueil@parc.example.com');
    await page.getByLabel('Address').fill('3 avenue du Parc\n69006 Lyon');
    await page.getByRole('switch', { name: 'Emergency clinic' }).click();
    await page
      .getByRole('group', { name: 'Primary vet of' })
      .getByRole('checkbox', { name: 'Rex' })
      .check();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page).toHaveURL(/\/app\/contacts\/01JCCC/);
    await expect(page.getByText('Contact saved.')).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Clinique du Parc – Dr Durand' }),
    ).toBeVisible();
    await expect(page.locator('a[href="tel:+33478123456"]')).toBeVisible();
    await expect(page.getByText('Emergency', { exact: true })).toBeVisible();
    await expect(page.getByRole('term').filter({ hasText: 'Primary vet of' })).toBeVisible();
    await expect(page.getByRole('definition').filter({ hasText: 'Rex' })).toBeVisible();
    expect(harness.creates).toEqual([
      {
        clinicName: 'Clinique du Parc',
        vetName: 'Dr Durand',
        phone: '04 78 12 34 56',
        email: 'accueil@parc.example.com',
        address: '3 avenue du Parc\n69006 Lyon',
        emergency: true,
        primaryForPetIds: [rexId],
      },
    ]);
    expect(contacts.writes[0]?.headers['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    await checkPage(page);
    // The pet profile now shows the primary vet with its tap actions.
    await page.goto(`/app/pets/${rexId}`);
    const card = page.locator('#pet-primary-vet').locator('xpath=ancestor::section[1]');
    await expect(card.getByRole('heading', { level: 2, name: 'Primary vet' })).toBeVisible();
    await expect(card.getByRole('link', { name: 'Clinique du Parc – Dr Durand' })).toBeVisible();
    await expect(card.locator('a[href="tel:+33478123456"]')).toBeVisible();
    await expect(card.getByText('Emergency', { exact: true })).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
  });

  test('[US-058] [FR-174] a phone number the service refuses is shown on the field', async ({
    page,
    backend,
  }) => {
    const { contacts } = await setup(page, backend);
    contacts.onWrite = (w) =>
      w.method === 'POST'
        ? {
            status: 422,
            body: {
              code: 'VALIDATION_FAILED',
              message: 'errors.validation',
              details: { issues: [{ path: ['phone'], code: 'invalid_phone' }] },
            },
          }
        : undefined;
    await page.goto('/app/contacts/new');
    await field(page, 'clinicName').fill('Clinique du Parc');
    await page.getByLabel('Phone').fill('0123456');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(
      page.locator('.ui-field__error').filter({ hasText: 'This phone number is not valid.' }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/contacts\/new$/);
    await checkPage(page);
  });

  test('[US-058] [FR-174] editing sends only the changed fields with If-Match; a 409 opens the conflict dialog', async ({
    page,
    backend,
  }) => {
    const { contacts } = await setup(page, backend);
    addContacts(contacts, contactView(1, { version: 3 }));
    const current = contactView(1, { vetName: 'Dr Autre', version: 5 });
    const normal = contacts.onWrite;
    let attempts = 0;
    contacts.onWrite = (w) => {
      if (w.method !== 'PATCH') return normal?.(w);
      attempts += 1;
      if (attempts === 1) {
        return {
          status: 409,
          body: { code: 'VERSION_CONFLICT', message: 'errors.conflict', details: { current } },
        };
      }
      return normal?.(w);
    };
    await page.goto(`/app/contacts/${cid(1)}/edit`);
    await expect(page.getByRole('heading', { level: 1, name: 'Edit contact' })).toBeVisible();
    await page.getByLabel('Vet', { exact: true }).fill('Dr Moi');
    await page.getByRole('button', { name: 'Save' }).click();
    const dialog = page.getByRole('dialog', { name: 'This record changed on another device' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'Dr Moi' })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'Dr Autre' })).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    contacts.contacts.set(cid(1), current);
    await dialog.getByRole('button', { name: 'Overwrite' }).click();
    await expect(page).toHaveURL(new RegExp(`/app/contacts/${cid(1)}$`));
    await expect(page.getByText('Contact saved.')).toBeVisible();
    expect(contacts.writes).toHaveLength(2);
    expect(contacts.writes[0]?.headers['if-match']).toContain('3');
    expect(contacts.writes[1]?.body).toEqual({ vetName: 'Dr Moi' });
    expect(contacts.writes[1]?.headers['if-match']).toContain('5');
  });

  test('[US-058] [FR-174] clearing the phone sends null', async ({ page, backend }) => {
    const { contacts } = await setup(page, backend);
    addContacts(contacts, contactView(1, { version: 2 }));
    await page.goto(`/app/contacts/${cid(1)}/edit`);
    await page.getByLabel('Phone').fill('');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page).toHaveURL(new RegExp(`/app/contacts/${cid(1)}$`));
    expect(contacts.writes[0]?.body).toEqual({ phone: null });
    expect(contacts.writes[0]?.headers['if-match']).toContain('2');
    await expect(page.locator('a[href^="tel:"]')).toHaveCount(0);
  });

  test('[US-058] [FR-174] deleting asks first, warns about the primary vet and keeps the vet name as text in the record', async ({
    page,
    backend,
  }) => {
    const { session, contacts, rexId } = await setup(page, backend);
    addContacts(contacts, contactView(1, { version: 4, primaryForPetIds: [rexId] }));
    const vet = {
      contactId: cid(1),
      clinicName: 'Clinique 1',
      vetName: 'Dr Martin',
      phoneE164: '+33478000000',
      emergency: false,
    };
    session.health.records.set(
      rid(4),
      recordBase(rexId, 4, 'vaccination', {
        date: shiftDay(session.today, -100),
        valences: ['rabies'],
        product: 'Nobivac',
        vetName: 'Dr Martin',
        clinic: 'Clinique 1',
        vetContactId: cid(1),
        vetContact: vet,
        version: 4,
      }),
    );
    // Before: the record shows the saved contact with its call action.
    await page.goto(`/app/pets/${rexId}/records/${rid(4)}`);
    const card = page.locator('#record-vet').locator('xpath=ancestor::section[1]');
    await expect(card.locator('a[href="tel:+33478000000"]')).toBeVisible();
    await page.goto(`/app/contacts/${cid(1)}`);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete this contact?' });
    await expect(
      dialog.getByText(
        '“Clinique 1 – Dr Martin” will be deleted. Visits and appointments linked to it keep its name as text, without the contact actions.',
      ),
    ).toBeVisible();
    await expect(dialog.getByText('It is the primary vet of Rex.')).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await dialog.getByRole('button', { name: 'Keep contact' }).click();
    await expect(dialog).toBeHidden();
    expect(contacts.writes).toEqual([]);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    // The service drops the link of the record to the contact and keeps the text.
    session.health.records.set(
      rid(4),
      recordBase(rexId, 4, 'vaccination', {
        date: shiftDay(session.today, -100),
        valences: ['rabies'],
        product: 'Nobivac',
        vetName: 'Dr Martin',
        clinic: 'Clinique 1',
        version: 4,
      }),
    );
    await page.getByRole('dialog').getByRole('button', { name: 'Delete contact' }).click();
    await expect(page).toHaveURL(/\/app\/contacts$/);
    await expect(page.getByText('Contact deleted.')).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'No vets saved' })).toBeVisible();
    expect(contacts.writes).toHaveLength(1);
    expect(contacts.writes[0]?.method).toBe('DELETE');
    expect(contacts.writes[0]?.headers['if-match']).toContain('4');
    await page.goto(`/app/pets/${rexId}/records/${rid(4)}`);
    await expect(page.getByText('Dr Martin').first()).toBeVisible();
    await expect(page.getByText('Clinique 1').first()).toBeVisible();
    await expect(page.locator('#record-vet')).toHaveCount(0);
    await expect(page.locator('a[href^="tel:"]')).toHaveCount(0);
  });

  test('[US-058] [FR-174] an unknown contact says it was not found', async ({ page, backend }) => {
    await setup(page, backend);
    await page.goto(`/app/contacts/${cid(9)}`);
    await expect(page.getByText('This contact was not found.')).toBeVisible();
    await checkPage(page);
  });
});

test.describe('[US-058] [FR-174] [FR-175] primary vet of a pet', () => {
  test('[US-058] [FR-174] "Choose a primary vet" sets then clears the primary vet with a PUT', async ({
    page,
    backend,
  }) => {
    const { contacts, rexId } = await setup(page, backend);
    addContacts(
      contacts,
      contactView(1, { clinicName: 'Clinique 1', vetName: undefined }),
      contactView(2, { clinicName: 'Urgences', vetName: undefined, emergency: true }),
    );
    await page.goto(`/app/pets/${rexId}`);
    const card = page.locator('#pet-primary-vet').locator('xpath=ancestor::section[1]');
    await expect(card.getByText('No primary vet')).toBeVisible();
    const save = card.getByRole('button', { name: 'Save' });
    await expect(save).toBeDisabled();
    await card.getByLabel('Choose a primary vet').selectOption({ label: 'Clinique 1' });
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await save.click();
    await expect(card.getByText('Clinique 1 is now Rex’s primary vet.')).toBeVisible();
    await expect(card.getByRole('link', { name: 'Clinique 1' })).toBeVisible();
    expect(contacts.writes[0]?.method).toBe('PUT');
    expect(contacts.writes[0]?.path).toBe(`/v1/pets/${rexId}/primary-vet`);
    expect(contacts.writes[0]?.body).toEqual({ contactId: cid(1) });
    // One primary vet per pet: choosing "No contact" clears it.
    await card.getByLabel('Choose a primary vet').selectOption({ label: 'No contact' });
    await save.click();
    await expect(card.getByText('Rex no longer has a primary vet.')).toBeVisible();
    await expect(card.getByText('No primary vet')).toBeVisible();
    expect(contacts.writes[1]?.body).toEqual({ contactId: null });
  });

  test('[US-058] [FR-174] with no saved contact the card links to "Add a vet"', async ({
    page,
    backend,
  }) => {
    const { rexId } = await setup(page, backend);
    await page.goto(`/app/pets/${rexId}`);
    const card = page.locator('#pet-primary-vet').locator('xpath=ancestor::section[1]');
    await expect(card.getByText('No saved contacts yet.')).toBeVisible();
    await expect(card.getByRole('link', { name: 'Add a vet' })).toHaveAttribute(
      'href',
      '/app/contacts/new',
    );
  });
});

/** Answers `POST /records` with 201 and the stored view (so the detail page opened after saving finds it). */
function acceptCreates(session: HealthSession, petId: string): void {
  session.health.onWrite = (w: HealthWrite) => {
    if (w.method !== 'POST' || w.action) return undefined;
    const record = recordBase(petId, 20, String(w.body.category), { ...w.body, version: 1 });
    session.health.records.set(rid(20), record);
    return { status: 201, body: record };
  };
}

test.describe('[US-058] [FR-176] vet picker in the record forms', () => {
  test('[US-058] [FR-176] choosing a contact fills the vet and clinic text and sends vetContactId; emergency clinics are listed first', async ({
    page,
    backend,
  }) => {
    const { session, contacts, rexId } = await setup(page, backend);
    addContacts(
      contacts,
      contactView(1, { clinicName: 'Clinique 1', vetName: 'Dr Martin' }),
      contactView(2, { clinicName: 'Urgences 24h', vetName: undefined, emergency: true }),
    );
    acceptCreates(session, rexId);
    await page.goto(`/app/pets/${rexId}/records/new`);
    const picker = page.getByLabel('Saved contact');
    await expect(picker.locator('option')).toHaveCount(3);
    const options = await picker
      .locator('option, optgroup')
      .evaluateAll((nodes) =>
        nodes.map(
          (n) => `${n.tagName}:${(n as HTMLElement).getAttribute('label') ?? n.textContent}`,
        ),
      );
    expect(options).toEqual([
      'OPTION:No contact',
      'OPTGROUP:Emergency clinics',
      'OPTION:Urgences 24h',
      'OPTION:Clinique 1 – Dr Martin',
    ]);
    await picker.selectOption({ label: 'Clinique 1 – Dr Martin' });
    await expect(page.getByLabel('Vet', { exact: true })).toHaveValue('Dr Martin');
    await expect(page.getByLabel('Clinic', { exact: true })).toHaveValue('Clinique 1');
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await page.getByLabel('Rabies', { exact: true }).check();
    await page.getByRole('button', { name: 'Save the record' }).click();
    await expect(page).toHaveURL(new RegExp(`/records/${rid(20)}$`));
    expect(session.health.writes[0]?.body).toMatchObject({
      category: 'vaccination',
      vetContactId: cid(1),
      vetName: 'Dr Martin',
      clinic: 'Clinique 1',
    });
  });

  test('[US-058] [FR-176] "Add a vet" inline saves a contact and selects it', async ({
    page,
    backend,
  }) => {
    const { session, harness, rexId } = await setup(page, backend);
    acceptCreates(session, rexId);
    await page.goto(`/app/pets/${rexId}/records/new`);
    await page.getByRole('button', { name: 'Add a vet' }).click();
    const group = page.getByRole('group', { name: 'Add a vet' });
    await group.getByRole('button', { name: 'Save' }).click();
    await expect(group.getByText('Enter the clinic or vet name.')).toBeVisible();
    await group.getByLabel('Clinic').fill('Nouvelle clinique');
    await group.getByLabel('Vet', { exact: true }).fill('Dr Neuf');
    await group.getByRole('button', { name: 'Save' }).click();
    await expect(group).toHaveCount(0);
    await expect(page.getByLabel('Saved contact')).toHaveValue(cid(50));
    await expect(page.getByLabel('Vet', { exact: true })).toHaveValue('Dr Neuf');
    await expect(page.getByLabel('Clinic', { exact: true })).toHaveValue('Nouvelle clinique');
    expect(harness.creates).toEqual([{ clinicName: 'Nouvelle clinique', vetName: 'Dr Neuf' }]);
  });
});

// ---------------------------------------------------------------------------- tap links on a mobile viewport

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const QUERY = encodeURIComponent('12 rue des Lilas, 69003 Lyon');

async function expectTapTargets(links: Locator): Promise<void> {
  const count = await links.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const box = await links.nth(i).boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  }
}

for (const [label, userAgent, maps, newTab] of [
  ['iOS', IPHONE, `maps://?q=${QUERY}`, false],
  ['Android', ANDROID, `geo:0,0?q=${QUERY}`, false],
  ['other platforms', DESKTOP, `https://www.openstreetmap.org/search?query=${QUERY}`, true],
] as const) {
  test.describe(`[US-058] [FR-175] tap links on a phone (${label})`, () => {
    test.use({ viewport: { width: 360, height: 740 }, userAgent });

    test(`[US-058] [FR-175] [NFR-022] call, email and maps links have the right hrefs and 44 px targets (${label})`, async ({
      page,
      backend,
    }) => {
      const { session, contacts, rexId } = await setup(page, backend);
      addContacts(contacts, contactView(1, { primaryForPetIds: [rexId] }));
      const rexDoc = session.pets.pets.find((p) => p.petId === rexId);
      if (rexDoc) rexDoc.primaryVetContactId = cid(1);
      // The list.
      await page.goto('/app/contacts');
      const actions = page.locator('.contacts-actions').first();
      await expect(actions.locator('a[href="tel:+33478000000"]')).toBeVisible();
      await expect(actions.locator('a[href="mailto:contact@clinique.example.com"]')).toBeVisible();
      await expect(actions.locator(`a[href="${maps}"]`)).toBeVisible();
      await expectTapTargets(actions.locator('a'));
      await checkPage(page);
      // The detail.
      await page.goto(`/app/contacts/${cid(1)}`);
      const detail = page.locator('.contacts-actions').first();
      await expect(detail.locator('a[href="tel:+33478000000"]')).toContainText('04 78 00 00 00');
      await expect(detail.locator(`a[href="${maps}"]`)).toContainText(
        '12 rue des Lilas, 69003 Lyon',
      );
      await expectTapTargets(detail.locator('a'));
      const mapsLink = detail.locator(`a[href="${maps}"]`);
      if (newTab) {
        await expect(mapsLink).toHaveAttribute('target', '_blank');
        await expect(mapsLink).toHaveAttribute('rel', /noopener/);
      } else {
        await expect(mapsLink).not.toHaveAttribute('target', '_blank');
      }
      await checkPage(page);
      // The pet profile card.
      await page.goto(`/app/pets/${rexId}`);
      const card = page.locator('#pet-primary-vet').locator('xpath=ancestor::section[1]');
      await expect(card.locator('a[href="tel:+33478000000"]')).toBeVisible();
      await expect(card.locator(`a[href="${maps}"]`)).toBeVisible();
      await expectTapTargets(card.locator('.contacts-actions a'));
    });

    test(`[US-058] [FR-175] the vet card of a record has the same links (${label})`, async ({
      page,
      backend,
    }) => {
      const { session, contacts, rexId } = await setup(page, backend);
      addContacts(contacts, contactView(1));
      session.health.records.set(
        rid(4),
        recordBase(rexId, 4, 'vaccination', {
          date: shiftDay(session.today, -100),
          valences: ['rabies'],
          product: 'Nobivac',
          vetContactId: cid(1),
          vetContact: {
            contactId: cid(1),
            clinicName: 'Clinique 1',
            vetName: 'Dr Martin',
            phoneE164: '+33478000000',
            email: 'contact@clinique.example.com',
            emergency: true,
          },
          version: 4,
        }),
      );
      await page.goto(`/app/pets/${rexId}/records/${rid(4)}`);
      const card = page.locator('#record-vet').locator('xpath=ancestor::section[1]');
      await expect(card.locator('a[href="tel:+33478000000"]')).toBeVisible();
      await expect(card.locator('a[href="mailto:contact@clinique.example.com"]')).toBeVisible();
      await expect(card.getByText('Emergency', { exact: true })).toBeVisible();
      await expectTapTargets(card.locator('.contacts-actions a'));
      await checkPage(page);
    });
  });
}
