// Pet profiles with mocked network [US-020] [US-021] [US-022] [FR-039] [FR-048..FR-058] [FR-056]
// [NFR-002] [NFR-022] [NFR-023] [NFR-024]: list, create (chip, passport, photo with keyboard crop,
// duplicate warning), limit, cat without category, edit with version conflict, archive and reactivate,
// typed-name deletion, FR and EN, offline, lazy chunks and CLS. Axe (WCAG 2.1 A/AA) and the 320 px
// reflow check run on every page; the scroll check comes first because axe can crash Firefox.
import type { Page } from '@playwright/test';
import { CLS_BUDGET, observeLayoutShift, readLayoutShift } from './fixtures/cls.ts';
import { expect, test } from './fixtures/mock-cognito.ts';
import { makePng, signInWithPets, todayBrussels } from './fixtures/pets-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

const CHIP = '250268712345678';

/** 320 px reflow first (Firefox axe crash), then axe on the settled page. */
async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

test.describe('[US-020] [FR-053] [FR-057] list', () => {
  test('[US-020] [FR-053] an empty account is invited to add a first pet', async ({
    page,
    backend,
  }) => {
    await signInWithPets(page, backend);
    await page.goto('/app/pets');
    await expect(page.getByRole('heading', { level: 1, name: 'My pets' })).toBeVisible();
    await expect(page.getByText('0 of 20 active pets')).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'No pets yet' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Add your first pet' })).toBeVisible();
    await checkPage(page);
  });

  test('[US-020] [FR-053] the list shows each pet and opens its profile', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    pets.addPet({ name: 'Rex', species: 'dog' });
    pets.addPet({ name: 'Miso', species: 'cat' });
    await page.goto('/app/pets');
    await expect(page.getByText('2 of 20 active pets')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Miso’s profile' })).toBeVisible();
    await checkPage(page);
    await page.getByRole('link', { name: 'Open Rex’s profile' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Rex' })).toBeVisible();
  });

  test('[US-020] [FR-057] at the limit the add control is disabled and explains why', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    pets.maxActivePets = 2;
    pets.addPet({ name: 'Rex', species: 'dog' });
    pets.addPet({ name: 'Miso', species: 'cat' });
    await page.goto('/app/pets');
    await expect(page.getByText('2 of 2 active pets')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add a pet' })).toBeDisabled();
    await expect(page.getByRole('link', { name: 'Add a pet' })).toHaveCount(0);
    await expect(page.getByText('Active pet limit reached')).toBeVisible();
    await expect(page.getByText('Archived pets do not count toward the limit.')).toBeVisible();
    await checkPage(page);
  });

  test('[US-020] [FR-057] a limit reached on the server is explained on the form and keeps the input', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    pets.maxActivePets = 0; // another device filled the account since the list was loaded
    await page.goto('/app/pets/new');
    await page.locator('#pet-name').fill('Biscuit');
    await page.locator('#pet-species').selectOption('dog');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Active pet limit reached')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Manage my pets' })).toBeVisible();
    await expect(page.locator('#pet-name')).toHaveValue('Biscuit');
    await checkPage(page);
  });
});

test.describe('[US-020] [US-021] [FR-048] [FR-049] [FR-050] [FR-052] [FR-056] create', () => {
  test('[US-020] [FR-048] [FR-049] [FR-050] [FR-052] [FR-056] a dog with chip, passport and a photo cropped by keyboard', async ({
    page,
    backend,
  }) => {
    const { api, pets } = await signInWithPets(page, backend);
    api.preferences.homeCountry = 'FR'; // the French category applies to dogs of French residents
    pets.addPet({
      name: 'Rex',
      species: 'dog',
      identification: {
        type: 'microchip',
        number: CHIP,
        normalisedNumber: CHIP,
        version: 1,
        updatedAt: new Date().toISOString(),
      },
    });
    await page.goto('/app/pets/new');
    await expect(page.getByRole('heading', { level: 1, name: 'Add a pet' })).toBeVisible();
    await checkPage(page);

    // Identity.
    await page.locator('#pet-name').fill('Biscuit');
    await page.locator('#pet-species').selectOption('dog');
    await page.locator('#pet-sex').selectOption('female');
    await page.locator('#pet-neutered').selectOption('yes');
    await page.locator('#pet-birth').fill('2020-03-15');
    await page.locator('#pet-breed').fill('Border collie');
    await page.locator('#pet-french-category').selectOption('none'); // dog + home country FR

    // Identification: a non-ISO number warns, then a duplicate warns; saving anyway is allowed.
    await page.locator('#pet-id-type').selectOption('microchip');
    await page.locator('#pet-id-number').fill('12345');
    await page.locator('#pet-id-number').blur();
    await expect(
      page.getByText('This is not an ISO 11784/11785 number', { exact: false }),
    ).toBeVisible();
    await page.locator('#pet-id-number').fill(CHIP);
    await page.locator('#pet-id-number').blur();
    await expect(
      page.getByText('This number is already used by Rex.', { exact: false }),
    ).toBeVisible();

    // Passport: the model is derived live from the issue date, with an override.
    await page.getByLabel('Add a passport').check();
    await page.locator('#pet-pp-number').fill('FR-2022-0042');
    await page.locator('#pet-pp-issue-date').fill('2022-05-10');
    await page.locator('#pet-pp-country').fill('fr');
    await expect(page.getByTestId('passport-model')).toContainText(
      'Model derived from the issue date: Legacy model (Regulation 577/2013)',
    );
    await expect(page.getByText('Rule being verified', { exact: false })).toBeVisible();
    await page.getByLabel('Older or unknown model').check();
    await expect(page.getByTestId('passport-model')).toContainText('Model: Older or unknown model');
    await page.getByLabel('Older or unknown model').uncheck();

    // Photo: pick a file, crop with the keyboard (zoom slider), check the 320 px layout with the cropper.
    await page
      .getByTestId('filepicker-files')
      .setInputFiles({ name: 'biscuit.png', mimeType: 'image/png', buffer: makePng(64, 48) });
    const cropper = page.getByRole('group', { name: 'Crop the photo' });
    await expect(cropper).toBeVisible();
    const zoom = cropper.getByLabel('Zoom');
    await zoom.focus();
    for (let i = 0; i < 10; i += 1) await zoom.press('ArrowRight');
    expect(Number(await zoom.inputValue())).toBeGreaterThan(100);
    await checkPage(page);

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Biscuit' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText('Biscuit has been added.')).toBeVisible();

    // What was sent: profile, identification and passport in one create, photo slot with the crop.
    const create = pets.callsTo('POST', /^\/v1\/pets$/);
    expect(create).toHaveLength(1);
    expect(create[0]?.headers['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(create[0]?.body).toMatchObject({
      name: 'Biscuit',
      species: 'dog',
      identification: { type: 'microchip', number: CHIP },
      passport: { number: 'FR-2022-0042', country: 'FR' },
    });
    expect(pets.photoSlots).toHaveLength(1);
    const slot = pets.photoSlots[0] as { contentType: string; crop?: { size: number } };
    expect(slot.contentType).toBe('image/png');
    expect(slot.crop?.size).toBeLessThan(1);
    expect(pets.storagePosts).toBe(1);

    // Profile: derived identification and passport texts, photo.
    await expect(page.getByText('Microchip, 250268712345678')).toBeVisible();
    await expect(page.getByText('Passport number: FR-2022-0042')).toBeVisible();
    await expect(page.getByText('Rule being verified', { exact: false })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Photo of Biscuit' })).toBeVisible();
    await checkPage(page);
  });

  test('[US-020] [FR-049] [FR-052] a tattoo shows its EU acceptance live from the date and legibility', async ({
    page,
    backend,
  }) => {
    await signInWithPets(page, backend);
    await page.goto('/app/pets/new');
    await page.locator('#pet-id-type').selectOption('tattoo');
    await page.locator('#pet-id-number').fill('ABC123');
    await expect(page.getByText('Enter the application date', { exact: false })).toBeVisible();
    await page.locator('#pet-id-date').fill('2011-01-10');
    await expect(
      page.getByText('Applied before 3 July 2011: acceptable for EU travel only if', {
        exact: false,
      }),
    ).toBeVisible();
    await page.getByLabel('The tattoo is clearly legible').check();
    await expect(
      page.getByText('Applied before 3 July 2011 and clearly legible', { exact: false }),
    ).toBeVisible();
    await page.locator('#pet-id-date').fill('2015-06-01');
    await expect(page.getByText('not accepted for EU travel', { exact: false })).toBeVisible();
    await checkPage(page);
  });

  test('[US-020] [FR-058] a cat has no French category and is created without one', async ({
    page,
    backend,
  }) => {
    const { api, pets } = await signInWithPets(page, backend);
    api.preferences.homeCountry = 'FR';
    await page.goto('/app/pets/new');
    await page.locator('#pet-species').selectOption('dog');
    await expect(page.locator('#pet-french-category')).toBeVisible();
    await page.locator('#pet-species').selectOption('cat');
    await expect(page.locator('#pet-french-category')).toHaveCount(0);
    await page.locator('#pet-name').fill('Miso');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Miso' })).toBeVisible();
    const body = pets.callsTo('POST', /^\/v1\/pets$/)[0]?.body as Record<string, unknown>;
    expect(body.species).toBe('cat');
    expect(body.frenchCategory ?? null).toBeNull();
    await expect(page.getByText('French category')).toHaveCount(0);
    await checkPage(page);
  });

  test('[US-020] [FR-048] required fields and a future date are refused with an error summary', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    await page.goto('/app/pets/new');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Enter the pet’s name.').first()).toBeVisible();
    await expect(page.getByText('Choose the pet’s species.').first()).toBeVisible();
    await checkPage(page);

    await page.locator('#pet-name').fill('Biscuit');
    await page.locator('#pet-species').selectOption('dog');
    await page.locator('#pet-birth').fill(todayBrussels(30));
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('The date cannot be in the future.').first()).toBeVisible();
    expect(pets.callsTo('POST', /^\/v1\/pets$/)).toHaveLength(0);

    // [NFR-022] WCAG 2.4.7: the date input shows the focus ring (T044 on dev found none).
    await page.locator('input[type="radio"][value="exact"]').focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#pet-birth')).toBeFocused();
    const outline = await page
      .locator('#pet-birth')
      .evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).not.toBe('none');
  });

  test('[US-020] [FR-056] a file that is not an image is refused before any upload', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    await page.goto('/app/pets/new');
    await page
      .getByTestId('filepicker-files')
      .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await expect(
      page.getByText('This file is not a supported image.', { exact: false }),
    ).toBeVisible();
    expect(pets.photoSlots).toHaveLength(0);
  });
});

test.describe('[US-021] [US-022] [FR-050] [FR-053] edit, status and deletion', () => {
  test('[US-022] [FR-053] a stale version shows the conflict message, reload recovers and the save works', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = pets.addPet({ name: 'Rex', species: 'dog' });
    await page.goto(`/app/pets/${rex.petId}/edit`);
    await expect(page.getByRole('heading', { level: 1, name: /Edit Rex/ })).toBeVisible();
    await checkPage(page);

    await page.locator('#pet-name').fill('Rexy');
    pets.changeElsewhere(rex.petId, { name: 'Rex II' }); // another device saved first
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('This profile changed elsewhere')).toBeVisible();
    await expect(page.getByText('Profile saved.')).toHaveCount(0);
    await expectNoAxeViolations(page, { pageStaysInUse: true });

    await page.getByRole('button', { name: 'Reload the profile' }).click();
    await expect(page.getByText('This profile changed elsewhere')).toHaveCount(0);
    await page.locator('#pet-name').fill('Rex III');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Rex III' })).toBeVisible();
    await expect(page.getByText('Profile saved.')).toBeVisible();

    const patches = pets.callsTo('PATCH', /^\/v1\/pets\/[^/]+$/);
    expect(patches[0]?.headers['if-match']).toBe('"v1"');
    expect(patches.at(-1)?.headers['if-match']).toBe('"v2"');
  });

  test('[US-022] [FR-053] [FR-054] archive a pet, see it read-only, find it in the archive and reactivate it', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = pets.addPet({ name: 'Rex', species: 'dog' });
    pets.addPet({ name: 'Miso', species: 'cat' });
    await page.goto(`/app/pets/${rex.petId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Rex' })).toBeVisible();
    await checkPage(page);

    await page.getByRole('button', { name: 'Mark as deceased' }).click();
    const dialog = page.getByRole('dialog', { name: 'Mark Rex as deceased?' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('its future reminders are cancelled');
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.getByText('Rex is now Deceased.')).toBeVisible();
    await expect(page.getByText('Rex is archived. This page is read-only.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit profile' })).toHaveCount(0);
    await checkPage(page);

    await page.goto('/app/pets');
    await expect(page.getByText('1 of 20 active pets')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Rex’s profile' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Archived pets' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Archived pets' })).toBeVisible();
    await expect(page.getByText(/Deceased on /)).toBeVisible();
    await checkPage(page);

    await page.getByRole('link', { name: 'Open Rex’s profile' }).click();
    await page.getByRole('button', { name: 'Reactivate Rex' }).click();
    await expect(page.getByText('Rex is now Active.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit profile' })).toBeVisible();
    const status = pets.callsTo('POST', /\/status$/);
    expect(status.map((c) => (c.body as { status: string }).status)).toEqual([
      'deceased',
      'active',
    ]);
    expect(status[1]?.headers['if-match']).toBe('"v2"');
  });

  test('[US-022] [FR-057] reactivation is refused at the limit and explains it', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    pets.maxActivePets = 1;
    pets.addPet({ name: 'Miso', species: 'cat' });
    const rex = pets.addPet({ name: 'Rex', species: 'dog', status: 'rehomed' });
    await page.goto(`/app/pets/${rex.petId}`);
    await page.getByRole('button', { name: 'Reactivate Rex' }).click();
    await expect(
      page.getByText('Rex stays archived because you already have 1 active pets.'),
    ).toBeVisible();
    await checkPage(page);
  });

  test('[US-022] [FR-054] the archived list is paginated', async ({ page, backend }) => {
    const { pets } = await signInWithPets(page, backend);
    for (const name of ['Aa', 'Bb', 'Cc']) {
      pets.addPet({ name, species: 'cat', status: 'rehomed' });
    }
    await page.goto('/app/pets?view=archived');
    await expect(page.getByRole('link', { name: /^Open .+ profile$/ })).toHaveCount(2);
    await page.getByRole('button', { name: 'Show more' }).click();
    await expect(page.getByRole('link', { name: /^Open .+ profile$/ })).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);
  });

  test('[US-022] [FR-055] deleting needs the exact typed name and removes the pet from the list', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = pets.addPet({ name: 'Rex', species: 'dog' });
    pets.addPet({ name: 'Miso', species: 'cat' });
    await page.goto(`/app/pets/${rex.petId}`);
    await page.getByRole('button', { name: 'Delete Rex permanently' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete Rex permanently' });
    await expect(dialog).toBeVisible();
    const confirm = dialog.getByRole('button', { name: 'Delete permanently' });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel('Type Rex to confirm').fill('rex');
    await expect(dialog.getByText('The name does not match. Nothing was deleted.')).toBeVisible();
    await expect(confirm).toBeDisabled();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await dialog.getByLabel('Type Rex to confirm').fill('Rex');
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect(page).toHaveURL(/\/app\/pets$/);
    await expect(page.getByText('1 of 20 active pets')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Rex’s profile' })).toHaveCount(0);
    expect(pets.callsTo('POST', /\/deletion$/)[0]?.body).toEqual({ confirmName: 'Rex' });
    await checkPage(page);
  });

  test('[US-021] [FR-050] passport and identification of an existing pet are shown and editable', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const now = new Date().toISOString();
    const rex = pets.addPet({
      name: 'Rex',
      species: 'dog',
      identification: {
        type: 'tattoo',
        number: 'ABC123',
        date: '2015-06-01',
        normalisedNumber: 'ABC123',
        version: 1,
        updatedAt: now,
      },
      passport: {
        passportId: '01Q00000000000000000000001',
        number: 'BE-77',
        version: 1,
        updatedAt: now,
      },
    });
    await page.goto(`/app/pets/${rex.petId}`);
    await expect(page.getByText('Tattoo, ABC123')).toBeVisible();
    await expect(page.getByText('not accepted for EU travel', { exact: false })).toBeVisible();
    await expect(page.getByText('Accepted until', { exact: false })).toBeVisible();
    await checkPage(page);

    await page.getByRole('link', { name: 'Edit profile' }).click();
    await expect(page.locator('#pet-pp-number')).toHaveValue('BE-77');
    await page.locator('#pet-pp-number').fill('BE-78');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Passport number: BE-78')).toBeVisible();
    expect(pets.callsTo('PUT', /\/passport$/)[0]?.headers['if-match']).toBe('"v1"');
  });

  test('[US-020] [FR-056] the photo of a profile can be replaced, adjusted by keyboard and removed', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = pets.addPet({ name: 'Rex', species: 'dog' });
    await page.goto(`/app/pets/${rex.petId}`);
    await page
      .getByTestId('filepicker-files')
      .setInputFiles({ name: 'rex.png', mimeType: 'image/png', buffer: makePng(64, 48) });
    await expect(page.getByText('Photo saved.')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('img', { name: 'Photo of Rex' })).toBeVisible();
    await checkPage(page);

    // The pill is not stretched to the file picker group's height (T044 on dev: a 94 px oval).
    if ((page.viewportSize()?.width ?? 0) >= 600) {
      const box = await page.getByRole('button', { name: 'Adjust the crop' }).boundingBox();
      expect(box?.height ?? 0).toBeLessThan(60);
    }

    await page.getByRole('button', { name: 'Adjust the crop' }).click();
    const dialog = page.getByRole('dialog', { name: 'Crop the photo' });
    await expect(dialog).toBeVisible();
    const zoom = dialog.getByLabel('Zoom');
    await zoom.focus();
    await zoom.press('End');
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('button', { name: 'Remove the photo' }).click();
    await expect(page.getByText('Photo removed.')).toBeVisible();
    await expect(page.getByRole('img', { name: 'No photo for Rex' })).toBeVisible();
  });
});

test.describe('[US-020] [NFR-023] French', () => {
  test('[US-020] [NFR-023] the whole create flow works in French', async ({ page, backend }) => {
    const { pets } = await signInWithPets(page, backend, 'fr');
    pets.addPet({ name: 'Rex', species: 'dog' });
    await page.goto('/app/pets');
    await expect(page.getByRole('heading', { level: 1, name: 'Mes animaux' })).toBeVisible();
    await expect(page.getByText('1 animaux actifs sur 20')).toBeVisible();
    await checkPage(page);

    await page.getByRole('link', { name: 'Ajouter un animal' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Ajouter un animal' })).toBeVisible();
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page.getByText('Saisissez le nom de l’animal.').first()).toBeVisible();
    await checkPage(page);

    await page.locator('#pet-name').fill('Miso');
    await page.locator('#pet-species').selectOption('cat');
    await page.locator('#pet-id-type').selectOption('microchip');
    await page.locator('#pet-id-number').fill('123');
    await page.locator('#pet-id-number').blur();
    await expect(page.getByText('Ce n’est pas un numéro ISO', { exact: false })).toBeVisible();
    await page.getByLabel('Ajouter un passeport').check();
    await page.locator('#pet-pp-number').fill('FR-1');
    await page.locator('#pet-pp-issue-date').fill('2022-05-10');
    await expect(page.getByTestId('passport-model')).toContainText(
      'Ancien modèle (règlement 577/2013)',
    );
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();

    await expect(page.getByRole('heading', { level: 1, name: 'Miso' })).toBeVisible();
    await expect(page.getByText('Miso a été ajouté.')).toBeVisible();
    await expect(page.getByText('Puce électronique, 123')).toBeVisible();
    await expect(page.getByText('Accepté jusqu’au', { exact: false })).toBeVisible();
    await checkPage(page);
  });
});

test.describe('[FR-039] offline', () => {
  test('[FR-039] offline the form is not sent, keeps what was typed and works again online', async ({
    page,
    context,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    await page.goto('/app/pets/new');
    await page.locator('#pet-name').fill('Biscuit');
    await page.locator('#pet-species').selectOption('dog');
    await context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await page.locator('#pet-name').press('Enter');
    await expect(page.getByText('You are offline, try again when connected')).toBeVisible();
    await expect(page.locator('#pet-name')).toHaveValue('Biscuit');
    await expect(page.locator('#pet-species')).toHaveValue('dog');
    expect(pets.callsTo('POST', /^\/v1\/pets$/)).toHaveLength(0);
    await checkPage(page);

    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Biscuit' })).toBeVisible();
    expect(pets.callsTo('POST', /^\/v1\/pets$/)).toHaveLength(1);
  });
});

test.describe('[NFR-002] performance', () => {
  test('[NFR-002] the pet chunks are not requested outside the pet pages', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = pets.addPet({ name: 'Rex', species: 'dog' });
    const chunks: string[] = [];
    page.on('request', (request) => {
      const match = /\/assets\/(PetListPage|PetFormPage|PetProfilePage|WeightPage)-/.exec(
        request.url(),
      );
      if (match) chunks.push(match[1] ?? '');
    });
    await page.goto('/app/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Account settings' })).toBeVisible();
    await page.goto('/app');
    // The 005 dashboard keeps the "My space" h1 (R-11); at 320 px the nav links sit behind the Menu button.
    await expect(page.getByRole('heading', { level: 1, name: 'My space' })).toBeVisible();
    expect(chunks).toEqual([]);

    await page.goto('/app/pets');
    await expect(page.getByRole('link', { name: 'Open Rex’s profile' })).toBeVisible();
    expect(chunks).toContain('PetListPage');
    expect(chunks).not.toContain('WeightPage');
    await page.goto(`/app/pets/${rex.petId}/weight`);
    await expect(page.getByRole('heading', { level: 1, name: /weight/ })).toBeVisible();
    expect(chunks).toContain('WeightPage');
  });

  test('[NFR-002] [NFR-024] layout shift stays under 0.1 on the list, the profile and the weight page', async ({
    page,
    backend,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'layout-shift entries exist in Chromium only');
    await observeLayoutShift(page);
    const { pets } = await signInWithPets(page, backend);
    const rex = pets.addPet({ name: 'Rex', species: 'dog', notes: 'Likes long walks.' });
    pets.addPet({ name: 'Miso', species: 'cat' });
    pets.addWeights(rex.petId, [
      { date: todayBrussels(-60), kg: 22.1 },
      { date: todayBrussels(-30), kg: 22.6 },
      { date: todayBrussels(-2), kg: 23.4 },
    ]);
    await page.goto('/app/pets');
    await expect(page.getByRole('link', { name: 'Open Rex’s profile' })).toBeVisible();
    expect(await readLayoutShift(page)).toBeLessThanOrEqual(CLS_BUDGET);

    await page.goto(`/app/pets/${rex.petId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Rex' })).toBeVisible();
    await expect(page.getByText('Likes long walks.')).toBeVisible();
    expect(await readLayoutShift(page)).toBeLessThanOrEqual(CLS_BUDGET);

    await page.goto(`/app/pets/${rex.petId}/weight`);
    await expect(page.getByRole('table')).toBeVisible();
    expect(await readLayoutShift(page)).toBeLessThanOrEqual(CLS_BUDGET);
  });
});
