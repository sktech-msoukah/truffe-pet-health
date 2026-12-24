// Weight log with mocked network [US-023] [FR-039] [FR-059] [FR-060] [FR-061] [NFR-022] [NFR-023]
// [NFR-024]: add, edit and delete with the time ranges, chart and table, validation, limit, read-only
// pets, French decimal comma, no interpretation of a weight, offline. Axe (WCAG 2.1 A/AA) and the 320 px
// reflow check run on every page; the scroll check comes first because axe can crash Firefox.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/mock-cognito.ts';
import { signInWithPets, todayBrussels, type PetDoc, type PetsApi } from './fixtures/pets-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

/** 320 px reflow first (Firefox axe crash), then axe on the settled page. */
async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

function seedRex(pets: PetsApi, extra: Partial<PetDoc> = {}): PetDoc {
  return pets.addPet({ name: 'Rex', species: 'dog', ...extra });
}

const rows = (page: Page): ReturnType<Page['locator']> => page.locator('tbody tr');

test.describe('[US-023] [FR-059] [FR-060] weight log', () => {
  test('[US-023] [FR-059] an empty log invites to add a first weight, which then shows in the table and the chart', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = seedRex(pets);
    await page.goto(`/app/pets/${rex.petId}/weight`);
    await expect(page.getByRole('heading', { level: 1, name: 'Rex’s weight' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'No weight recorded' })).toBeVisible();
    await checkPage(page);

    await page.getByRole('button', { name: 'Add a weight' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a weight' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Date')).toHaveValue(todayBrussels());
    await checkPage(page);
    await dialog.getByLabel('Weight (kg)').fill('23.4');
    await dialog.getByLabel('Note').fill('After the walk');
    await dialog.getByRole('button', { name: 'Save' }).click();

    await expect(page.getByText('Weight saved.')).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText('23.4 kg');
    await expect(rows(page).first()).toContainText('After the walk');
    await expect(page.getByRole('img', { name: /^Weight over time\. One entry on/ })).toBeVisible();

    const post = pets.callsTo('POST', /\/weights$/);
    expect(post).toHaveLength(1);
    expect(post[0]?.headers['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(post[0]?.body).toEqual({ date: todayBrussels(), kg: 23.4, note: 'After the walk' });
    await checkPage(page);
  });

  test('[US-023] [FR-060] the ranges 3 months, 1 year and all filter the chart and the table', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = seedRex(pets);
    pets.addWeights(rex.petId, [
      { date: todayBrussels(-10), kg: 23.4 },
      { date: todayBrussels(-200), kg: 22.8 },
      { date: todayBrussels(-600), kg: 21 },
    ]);
    await page.goto(`/app/pets/${rex.petId}/weight`);
    await expect(page.getByRole('table')).toBeVisible();
    // The default range is one year.
    await expect(page.getByLabel('1 year')).toBeChecked();
    await expect(rows(page)).toHaveCount(2);
    await expect(
      page.getByRole('img', { name: /^Weight over time\. 2 entries from/ }),
    ).toBeVisible();
    await checkPage(page);

    await page.getByLabel('3 months').check();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText('23.4 kg');
    await expect(page.getByRole('img', { name: /^Weight over time\. One entry on/ })).toBeVisible();

    await page.getByLabel('All', { exact: true }).check();
    await expect(rows(page)).toHaveCount(3);
    await expect(
      page.getByRole('img', { name: /^Weight over time\. 3 entries from/ }),
    ).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
  });

  test('[US-023] [FR-059] an entry is edited with If-Match and deleted after a confirmation', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = seedRex(pets);
    pets.addWeights(rex.petId, [
      { date: todayBrussels(-10), kg: 23.4 },
      { date: todayBrussels(-5), kg: 23.8, note: 'Vet' },
    ]);
    await page.goto(`/app/pets/${rex.petId}/weight`);
    await expect(rows(page)).toHaveCount(2);

    await page
      .getByRole('button', { name: /^Edit a weight \S/ })
      .first()
      .click();
    const edit = page.getByRole('dialog', { name: 'Edit a weight' });
    await expect(edit.getByLabel('Weight (kg)')).toHaveValue('23.8');
    await edit.getByLabel('Weight (kg)').fill('24.1');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Weight saved.')).toBeVisible();
    await expect(page.getByRole('table')).toContainText('24.1 kg');
    const put = pets.callsTo('PUT', /\/weights\/[^/]+$/);
    expect(put).toHaveLength(1);
    expect(put[0]?.headers['if-match']).toBe('"v1"');
    expect(put[0]?.body).toMatchObject({ kg: 24.1, note: 'Vet' });

    await page
      .getByRole('button', { name: /^Delete \S/ })
      .first()
      .click();
    const confirm = page.getByRole('dialog', { name: 'Delete this weight?' });
    await expect(confirm).toContainText('24.1 kg');
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByText('Weight deleted.')).toBeVisible();
    await expect(rows(page)).toHaveCount(1);
    expect(pets.callsTo('DELETE', /\/weights\/[^/]+$/)[0]?.headers['if-match']).toBe('"v2"');
    await checkPage(page);
  });

  test('[US-023] [FR-059] [NFR-023] the form refuses out-of-range, too precise, malformed and future values', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = seedRex(pets);
    await page.goto(`/app/pets/${rex.petId}/weight`);
    await page.getByRole('button', { name: 'Add a weight' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a weight' });
    const kg = dialog.getByLabel('Weight (kg)');
    const save = dialog.getByRole('button', { name: 'Save' });

    await save.click();
    await expect(dialog.getByText('This field is required.')).toBeVisible();
    await expectNoAxeViolations(page, { pageStaysInUse: true });
    await kg.fill('0.05');
    await save.click();
    await expect(dialog.getByText('Enter a weight between 0.1 and 150 kg.')).toBeVisible();
    await kg.fill('151');
    await save.click();
    await expect(dialog.getByText('Enter a weight between 0.1 and 150 kg.')).toBeVisible();
    await kg.fill('23.45');
    await save.click();
    await expect(dialog.getByText('One decimal at most.', { exact: true })).toBeVisible();
    await kg.fill('abc');
    await save.click();
    await expect(dialog.getByText('Enter a number, for example 23.4.')).toBeVisible();
    await kg.fill('23.4');
    await dialog.getByLabel('Date').fill(todayBrussels(5));
    await save.click();
    await expect(dialog.getByText('The date cannot be in the future.')).toBeVisible();
    await expectNoHorizontalScroll(page);
    expect(pets.callsTo('POST', /\/weights$/)).toHaveLength(0);
  });

  test('[US-023] [FR-059] the entry limit hides the add button and a server refusal is explained', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = seedRex(pets);
    pets.maxWeights = 2;
    pets.addWeights(rex.petId, [
      { date: todayBrussels(-3), kg: 23 },
      { date: todayBrussels(-2), kg: 23.1 },
    ]);
    await page.goto(`/app/pets/${rex.petId}/weight`);
    await expect(
      page.getByText('This pet has reached the maximum of 2 weight entries.', { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add a weight' })).toHaveCount(0);
    await checkPage(page);

    // Another device filled the log after this page was loaded.
    const other = pets.addPet({ name: 'Miso', species: 'cat' });
    pets.maxWeights = 3;
    pets.addWeights(other.petId, [{ date: todayBrussels(-3), kg: 4 }]);
    await page.goto(`/app/pets/${other.petId}/weight`);
    await page.getByRole('button', { name: 'Add a weight' }).click();
    pets.maxWeights = 1;
    const dialog = page.getByRole('dialog', { name: 'Add a weight' });
    await dialog.getByLabel('Weight (kg)').fill('4.2');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(
      dialog.getByText('This pet has reached the maximum of 1 weight entries.', { exact: false }),
    ).toBeVisible();
    await expect(dialog.getByLabel('Weight (kg)')).toHaveValue('4.2');
  });

  test('[US-023] [FR-054] an archived pet has a read-only log', async ({ page, backend }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = seedRex(pets, { status: 'deceased' });
    pets.addWeights(rex.petId, [{ date: todayBrussels(-30), kg: 23 }]);
    await page.goto(`/app/pets/${rex.petId}/weight`);
    await expect(page.getByRole('table')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add a weight' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Edit a weight \S/ })).toHaveCount(0);
    await expect(page.getByRole('columnheader', { name: 'Actions' })).toHaveCount(0);
    await checkPage(page);
  });

  test('[US-023] [FR-060] the weight page can be left for the profile and a missing pet is explained', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = seedRex(pets);
    await page.goto(`/app/pets/${rex.petId}/weight`);
    await page.getByRole('link', { name: 'Back to the profile' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Rex' })).toBeVisible();
    await page.getByRole('link', { name: 'Weight log' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Rex’s weight' })).toBeVisible();

    await page.goto('/app/pets/01P99999999999999999999999/weight');
    await expect(
      page.getByText('The weight log could not be loaded.', { exact: false }),
    ).toBeVisible();
    await checkPage(page);
  });
});

test.describe('[US-023] [FR-061] no interpretation of a weight', () => {
  test('[US-023] [FR-061] the page shows numbers and dates only, never a verdict', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = seedRex(pets);
    pets.addWeights(rex.petId, [
      { date: todayBrussels(-90), kg: 12 },
      { date: todayBrussels(-1), kg: 45 }, // a +275 % jump: still no comment
    ]);
    await page.goto(`/app/pets/${rex.petId}/weight`);
    await expect(page.getByRole('table')).toBeVisible();
    const text = (await page.locator('main').innerText()).toLowerCase();
    expect(text).not.toMatch(
      /overweight|underweight|obes|ideal|healthy|normal range|too (high|low)|gain|loss|diet|surpoids|maigre|ob[eè]se|sant[eé]|r[eé]gime|trop/,
    );
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});

test.describe('[US-023] [NFR-023] French', () => {
  test('[US-023] [NFR-023] the decimal comma is accepted and shown, and the page is in French', async ({
    page,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend, 'fr');
    const rex = seedRex(pets);
    await page.goto(`/app/pets/${rex.petId}/weight`);
    await expect(page.getByRole('heading', { level: 1, name: 'Poids de Rex' })).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Aucun poids enregistré' }),
    ).toBeVisible();
    await checkPage(page);

    await page.getByRole('button', { name: 'Ajouter un poids' }).click();
    const dialog = page.getByRole('dialog', { name: 'Ajouter un poids' });
    await expect(
      dialog.getByText('Utilisez , comme séparateur décimal.', { exact: false }),
    ).toBeVisible();
    await dialog.getByLabel('Poids (kg)').fill('23,45');
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(dialog.getByText('Une décimale au maximum.', { exact: true })).toBeVisible();
    await dialog.getByLabel('Poids (kg)').fill('23,4');
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();

    await expect(page.getByText('Poids enregistré.')).toBeVisible();
    await expect(rows(page).first()).toContainText('23,4 kg');
    expect(pets.callsTo('POST', /\/weights$/)[0]?.body).toMatchObject({ kg: 23.4 });
    await expect(
      page.getByRole('img', { name: /^Poids au fil du temps\. Une pesée le/ }),
    ).toBeVisible();
    await checkPage(page);

    await page
      .getByRole('button', { name: /^Supprimer \S/ })
      .first()
      .click();
    const confirm = page.getByRole('dialog', { name: 'Supprimer ce poids ?' });
    await expect(confirm).toContainText('23,4 kg');
    await confirm.getByRole('button', { name: 'Supprimer', exact: true }).click();
    await expect(page.getByText('Poids supprimé.')).toBeVisible();
  });
});

test.describe('[FR-039] offline', () => {
  test('[FR-039] offline a weight is not sent and the form keeps what was typed', async ({
    page,
    context,
    backend,
  }) => {
    const { pets } = await signInWithPets(page, backend);
    const rex = seedRex(pets);
    await page.goto(`/app/pets/${rex.petId}/weight`);
    await page.getByRole('button', { name: 'Add a weight' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a weight' });
    await dialog.getByLabel('Weight (kg)').fill('23.4');
    await context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await dialog.getByLabel('Weight (kg)').press('Enter');
    await expect(dialog.getByText('You are offline, try again when connected')).toBeVisible();
    await expect(dialog.getByLabel('Weight (kg)')).toHaveValue('23.4');
    expect(pets.callsTo('POST', /\/weights$/)).toHaveLength(0);

    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Weight saved.')).toBeVisible();
    expect(pets.callsTo('POST', /\/weights$/)).toHaveLength(1);
  });
});
