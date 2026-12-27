// AI import review with mocked network [US-047] [US-048] [FR-130] [FR-132] [FR-136] [FR-137] [FR-138] [FR-139] [FR-140]
// [FR-141] [FR-142] [FR-143] [FR-144] [FR-145] [FR-214] [NFR-022] [NFR-023] [NFR-024] (CL-15, CL-17..CL-24): side by side
// at desktop, stacked with a toggle at 320 px, highlight and zoom, flags and acknowledgements, accept disabled then
// enabled, edit and reject, validation, duplicates, chip mismatch, new pet, autosave and the conflict dialog, accept all
// remaining, DISC-3, keep originals and the storage refusal, the 202 progress, the empty review (R-15), the keyboard-only
// path, axe in FR and EN. The stateful mock (fixtures/imports-api.ts) answers like the server. No AI call is made.
import type { Page } from '@playwright/test';
import { tr } from './fixtures/catalogue.ts';
import { field, fileIdOf, proposal, iid } from './fixtures/imports-api.ts';
import {
  defaultProposals,
  IMPORT_N,
  setupReview,
  type ReviewSetup,
} from './fixtures/imports-setup.ts';
import { expect, test, type Lang } from './fixtures/mock-cognito.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

const en = (key: string, params?: Record<string, string | number>): string =>
  tr('en', 'imports', key, params);

const REVIEW = `/app/imports/${iid(IMPORT_N)}/review`;

const wide = (page: Page): boolean => (page.viewportSize()?.width ?? 0) >= 1024;

/** The card of a proposal by its title ("Rabies vaccination, 2025-03-01"). */
const card = (page: Page, title: string | RegExp) => page.getByRole('article', { name: title });
const RABIES = /Rabies vaccination, 2025-03-01/;
const DEWORM = /Antiparasitic treatment, 2025-04-10/;
const VACC = /Vaccination, 2025-05-02/;
const accept = (page: Page, title: RegExp) =>
  card(page, title).getByRole('button', { name: /^Accept:/ });
const reject = (page: Page, title: RegExp) =>
  card(page, title).getByRole('button', { name: /^Reject:/ });
const row = (page: Page, title: RegExp, name: string) =>
  card(page, title).locator(`li[data-field="${name}"]`);
const disc3 = (page: Page) => page.getByRole('checkbox', { name: en('confirm.disc3') });
const save = (page: Page) => page.getByRole('button', { name: /^Save to Rex/ });

/** Switches to the proposals pane on a stacked layout (320 px), no-op on desktop. */
async function proposalsPane(page: Page): Promise<void> {
  if (wide(page)) return;
  await page.getByRole('tab', { name: en('review.tabProposals') }).click();
}

async function open(page: Page, s: ReviewSetup): Promise<void> {
  await page.goto(REVIEW);
  await expect(page.getByRole('heading', { level: 1, name: en('review.title') })).toBeVisible();
  await expect(card(page, RABIES)).toBeVisible();
  void s;
}

/** Decides every proposal of the default review (batch checked, others accepted or rejected). */
async function decideAll(page: Page): Promise<void> {
  await row(page, RABIES, 'batch')
    .getByRole('button', { name: /^I checked/ })
    .click();
  await accept(page, RABIES).click();
  await reject(page, DEWORM).click();
  await accept(page, VACC).click();
}

test.describe('[US-047] review', () => {
  test('[US-047] [FR-136] side by side on desktop, stacked with a toggle on a phone; the selected field is highlighted on the source page', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    await open(page, s);
    const tabs = page.getByRole('tablist', { name: en('review.tabs') });
    const source = page.getByRole('region', { name: en('review.document') });
    if (wide(page)) {
      // Both panes are on screen at once, the toggle is not.
      await expect(tabs).toBeHidden();
      await expect(source).toBeVisible();
      const a = await source.boundingBox();
      const b = await card(page, RABIES).boundingBox();
      expect(a && b && a.x + a.width <= b.x + 1).toBe(true);
    } else {
      await expect(tabs).toBeVisible();
      await expect(source).toBeHidden();
    }
    if (wide(page))
      await expect(page.getByRole('img', { name: /File 1, page 1 of 1/ })).toHaveCount(1);
    // "valid until" → the location is highlighted next to the editable value.
    await row(page, RABIES, 'validUntil')
      .getByRole('button', { name: /Show on the document/ })
      .click();
    await expect(page.getByRole('img', { name: en('review.highlight') })).toBeVisible();
    await expect(source).toBeVisible();
    await expect(page.locator('.imports-highlight__rect')).toHaveCount(1);
    await checkPage(page);
    if (!wide(page)) {
      await page.getByRole('button', { name: en('review.backToField') }).click();
      await expect(card(page, RABIES)).toBeVisible();
    }
  });

  test('[US-047] [FR-136] pages and zoom: next and previous page, zoom steps', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend, 'en', { pages: 2 });
    await open(page, s);
    if (!wide(page)) await page.getByRole('tab', { name: en('review.tabDocument') }).click();
    await expect(page.getByText('File 1, page 1 of 2').first()).toBeVisible();
    await page.getByRole('button', { name: en('review.nextPage') }).click();
    await expect(page.getByText('File 1, page 2 of 2').first()).toBeVisible();
    await expect(page.getByRole('button', { name: en('review.nextPage') })).toBeDisabled();
    await page.getByRole('button', { name: en('review.previousPage') }).click();
    await expect(page.getByText('File 1, page 1 of 2').first()).toBeVisible();
    await page.getByRole('button', { name: tr('en', 'documents', 'zoom.in') }).click();
    await expect(page.locator('.imports-doc .ui-zoom--150')).toHaveCount(1);
    await page.getByRole('button', { name: tr('en', 'documents', 'zoom.reset') }).click();
    await expect(page.locator('.imports-doc .ui-zoom--100')).toHaveCount(1);
    await checkPage(page);
  });

  test('[US-047] [FR-137] nothing is saved before the confirmation: every proposal says "Not saved, to review" and no record is written', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.method() !== 'GET' && r.url().includes('/records')) writes.push(r.url());
    });
    await open(page, s);
    await expect(card(page, RABIES)).toContainText(en('notSaved'));
    await expect(card(page, VACC)).toContainText(en('notSaved'));
    await reject(page, DEWORM).click();
    await expect(card(page, DEWORM)).toHaveAttribute('data-decision', 'rejected');
    expect(s.bk.confirms).toEqual([]);
    expect(writes).toEqual([]);
  });

  test('[US-047] [FR-138] [FR-139] a low-confidence field blocks "Accept" and "Accept all remaining" until it is checked', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    await open(page, s);
    await expect(accept(page, RABIES)).toBeDisabled();
    await expect(card(page, RABIES)).toContainText(en('decision.acknowledgementRequired'));
    await expect(row(page, RABIES, 'batch')).toContainText(en('confidence.low'));
    await expect(row(page, RABIES, 'batch')).toContainText(en('decision.needsCheck'));
    // The flag is on a proposal that is still undecided: "Accept all remaining" is not offered.
    await expect(page.getByRole('button', { name: en('decision.acceptAllRemaining') })).toHaveCount(
      0,
    );
    const toggle = row(page, RABIES, 'batch').getByRole('button', { name: /^I checked Batch/ });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(accept(page, RABIES)).toBeEnabled();
    expect(s.bk.proposalPatches.at(-1)?.body).toEqual({ acknowledge: ['batch'] });
    await accept(page, RABIES).click();
    await expect(card(page, RABIES)).toHaveAttribute('data-decision', 'accepted');
    await expect(
      page.getByRole('button', { name: en('decision.acceptAllRemaining') }),
    ).toBeVisible();
    await checkPage(page);
  });

  test('[US-047] [FR-138] [FR-143] edit a value and accept, reject a misread record: the edit is marked "Edited by you"', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    await open(page, s);
    const dateRow = row(page, VACC, 'date');
    await dateRow.getByRole('button', { name: /^Edit Date$/ }).click();
    await page.getByRole('textbox', { name: 'Edit Date' }).fill('2025-05-03');
    await page.getByRole('button', { name: en('decision.saveEdit') }).click();
    const edited = row(page, /Vaccination, 2025-05-03/, 'date');
    await expect(edited).toContainText('2025-05-03');
    await expect(edited).toContainText(en('reviewScreen.editedByUser'));
    expect(s.bk.proposalPatches.at(-1)?.body).toEqual({ edits: { date: '2025-05-03' } });
    // The card title follows the corrected date.
    await accept(page, /Vaccination, 2025-05-03/).click();
    await reject(page, DEWORM).click();
    await expect(card(page, DEWORM)).toContainText(en('decision.rejectedBadge'));
    await expect(card(page, /Vaccination, 2025-05-03/)).toContainText(en('decision.acceptedBadge'));
    // Undo puts it back to review.
    await card(page, DEWORM)
      .getByRole('button', { name: /^Undo:/ })
      .click();
    await expect(card(page, DEWORM)).toHaveAttribute('data-decision', 'undecided');
    await checkPage(page);
  });

  test('[US-047] [FR-140] a proposed "valid until" earlier than the date cannot be accepted until it is fixed', async ({
    page,
    backend,
  }) => {
    const proposals = [
      proposal(1, 'rabies_vaccination', {
        date: field(IMPORT_N, '2025-03-01'),
        validUntil: field(IMPORT_N, '2024-03-01'),
      }),
    ];
    proposals[0] = {
      ...proposals[0],
      validationIssues: [{ path: ['validUntil'], code: 'valid_until_before_date' }],
    };
    const s = await setupReview(page, backend, 'en', { proposals });
    await open(page, s);
    await expect(accept(page, RABIES)).toBeDisabled();
    await expect(card(page, RABIES)).toContainText(en('decision.validationFailed'));
    await expect(row(page, RABIES, 'validUntil')).toContainText('To correct: Valid until');
    await checkPage(page);
    await row(page, RABIES, 'validUntil')
      .getByRole('button', { name: /^Edit Valid until$/ })
      .click();
    await page.getByRole('textbox', { name: 'Edit Valid until' }).fill('2028-03-01');
    await page.getByRole('button', { name: en('decision.saveEdit') }).click();
    await expect(accept(page, RABIES)).toBeEnabled();
    await expect(card(page, RABIES)).not.toContainText(en('decision.validationFailed'));
  });

  test('[US-047] [FR-143] [FR-144] [FR-214] DISC-3 and every decision are needed to save; "N left to review"; the confirmation posts until 200', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    s.bk.confirmAnswers.push(
      { status: 202, body: { status: 'confirming', progress: { done: 1, total: 3 } } },
      {
        status: 200,
        body: {
          status: 'confirmed',
          createdRecords: 2,
          skippedContacts: 1,
          reminderProposals: 2,
          originals: 'none',
        },
      },
    );
    await open(page, s);
    // Three proposals left: the button is off and says why.
    await expect(save(page)).toBeDisabled();
    await expect(page.getByText('3 proposals left to review')).toBeVisible();
    await expect(page.getByText(en('confirm.disc3Required'))).toBeVisible();
    await decideAll(page);
    await expect(page.getByText(/proposals? left to review/)).toHaveCount(0);
    // All decided but DISC-3 not ticked: nothing is saved.
    await expect(save(page)).toBeDisabled();
    await expect(page.getByText(en('confirm.disc3Required'))).toBeVisible();
    expect(s.bk.confirms).toEqual([]);
    await expect(page.locator('.imports-confirm__disc1')).toBeVisible();
    await checkPage(page);
    await disc3(page).check();
    await expect(save(page)).toBeEnabled();
    await save(page).click();
    await expect(page.getByText('1 of 3 saved')).toBeVisible();
    await expect(page.getByText(en('confirm.success'))).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText(en('confirm.skippedContact'))).toBeVisible();
    expect(s.bk.confirms).toHaveLength(2);
    expect(s.bk.confirms.map((c) => c.body)).toEqual([
      { disc3: true, keepOriginals: false },
      { disc3: true, keepOriginals: false },
    ]);
    // A new Idempotency-Key per post (a same-key replay would return the stored 202).
    expect(new Set(s.bk.confirms.map((c) => c.key)).size).toBe(2);
    await expect(page.getByRole('link', { name: en('detail.reminders') })).toHaveAttribute(
      'href',
      `/app/imports/${iid(IMPORT_N)}/reminders`,
    );
    await checkPage(page);
  });

  test('[US-047] [FR-139] "Accept all remaining" decides the proposals that carry no flag', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend, 'en', {
      proposals: defaultProposals().slice(1),
    });
    await open(page, s).catch(() => undefined);
    await page.goto(REVIEW);
    await expect(card(page, DEWORM)).toBeVisible();
    await page.getByRole('button', { name: en('decision.acceptAllRemaining') }).click();
    await expect(card(page, DEWORM)).toHaveAttribute('data-decision', 'accepted');
    await expect(card(page, VACC)).toHaveAttribute('data-decision', 'accepted');
    expect(s.bk.acceptRemainingCalls).toBe(1);
    await expect(page.getByRole('button', { name: en('decision.acceptAllRemaining') })).toHaveCount(
      0,
    );
    await expect(save(page)).toBeDisabled();
    await disc3(page).check();
    await expect(save(page)).toBeEnabled();
  });

  test('[US-047] [FR-144] resume on another device: the fields acknowledged earlier are still acknowledged and the autosave shows', async ({
    page,
    backend,
  }) => {
    const proposals = defaultProposals();
    proposals[0] = proposal(1, 'rabies_vaccination', {
      date: field(IMPORT_N, '2025-03-01'),
      batch: field(IMPORT_N, 'AB123', {
        confidence: 'low',
        requiresAck: true,
        acknowledged: true,
      }),
    });
    const s = await setupReview(page, backend, 'en', { proposals });
    await open(page, s);
    await expect(
      row(page, RABIES, 'batch').getByRole('button', { name: /^I checked Batch/ }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(accept(page, RABIES)).toBeEnabled();
    await accept(page, RABIES).click();
    await expect(page.getByText(en('saved'), { exact: true })).toBeVisible();
    await page.reload();
    await expect(card(page, RABIES)).toHaveAttribute('data-decision', 'accepted');
  });

  test('[US-047] [FR-144] [NFR-034] two devices edit the same proposal: the conflict dialog offers Reload and Overwrite', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    await open(page, s);
    // Another device changed the product meanwhile.
    s.bk.conflictNext = true;
    const other = s.review.proposals[2];
    if (other) {
      const product = other.fields.product;
      if (product) product.value = 'Eurican (other device)';
      other.version = 2;
    }
    const productRow = row(page, VACC, 'product');
    await productRow.getByRole('button', { name: /^Edit Product$/ }).click();
    await page.getByRole('textbox', { name: 'Edit Product' }).fill('Mine');
    await page.getByRole('button', { name: en('decision.saveEdit') }).click();
    const dialog = page.getByRole('dialog', { name: tr('en', 'records', 'conflict.title') });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Mine');
    await expect(dialog).toContainText('Eurican (other device)');
    await checkPage(page);
    // Reload: my change is dropped, the other device's value shows.
    await dialog.getByRole('button', { name: tr('en', 'records', 'conflict.reload') }).click();
    await expect(dialog).toBeHidden();
    await expect(productRow).toContainText('Eurican (other device)');
    // Second round: Overwrite resends with the current version.
    s.bk.conflictNext = true;
    await productRow.getByRole('button', { name: /^Edit Product$/ }).click();
    await page.getByRole('textbox', { name: 'Edit Product' }).fill('Mine again');
    await page.getByRole('button', { name: en('decision.saveEdit') }).click();
    await page
      .getByRole('dialog', { name: tr('en', 'records', 'conflict.title') })
      .getByRole('button', { name: tr('en', 'records', 'conflict.overwrite') })
      .click();
    await expect(productRow).toContainText('Mine again');
    const last = s.bk.proposalPatches.at(-1);
    expect(last?.body).toEqual({ edits: { product: 'Mine again' } });
    expect(last?.ifMatch).toBe(2);
  });

  test('[US-048] [FR-141] a duplicate is flagged: skip by default, add anyway or merge on request', async ({
    page,
    backend,
  }) => {
    const proposals = defaultProposals().slice(2);
    proposals[0] = {
      ...proposals[0],
      duplicateOf: { recordId: '01JCCCCCCCCCCCCCCCCCCCCC01', date: '2025-05-02', title: 'Eurican' },
    };
    const s = await setupReview(page, backend, 'en', { proposals });
    await page.goto(REVIEW);
    const dup = card(page, VACC).getByRole('group', { name: en('duplicate.badge') });
    await expect(dup).toBeVisible();
    await expect(dup.getByRole('radio', { name: en('duplicate.skip') })).toBeChecked();
    await dup.getByRole('radio', { name: en('duplicate.merge') }).click();
    await expect(dup.getByRole('radio', { name: en('duplicate.merge') })).toBeChecked();
    await expect(dup).toContainText(en('duplicate.mergeHint'));
    expect(s.bk.proposalPatches.at(-1)?.body).toEqual({ duplicateAction: 'merge' });
    await dup.getByRole('radio', { name: en('duplicate.add') }).click();
    await expect(dup.getByRole('radio', { name: en('duplicate.add') })).toBeChecked();
    expect(s.bk.proposalPatches.at(-1)?.body).toEqual({ duplicateAction: 'add' });
    await checkPage(page);
  });

  test('[US-048] [FR-142] a chip mismatch blocks the confirmation until it is resolved in the dialog', async ({
    page,
    backend,
  }) => {
    const s0 = await setupReview(page, backend, 'en', {
      proposals: defaultProposals().slice(2),
      groups: [
        {
          groupId: 'g1',
          label: 'Pet 1',
          labelParams: { index: 1, chipSuffix: '901' },
          proposalCount: 1,
          mismatch: { targetNumberSuffix: '123', documentNumberSuffix: '901' },
        },
      ],
    });
    // The group is assigned to Rex but the document number differs.
    const group = s0.review.import.groups?.[0];
    if (group) {
      group.assignment = { kind: 'pet', petId: s0.rex.petId };
      if (group.mismatch) group.mismatch.otherPetId = s0.miso.petId;
    }
    await page.goto(REVIEW);
    await accept(page, VACC).click();
    await disc3(page).check();
    await expect(save(page)).toBeDisabled();
    await expect(page.getByText(en('mismatch.blocking')).first()).toBeVisible();
    await checkPage(page);
    await page.getByRole('button', { name: en('reviewScreen.resolve') }).click();
    const dialog = page.getByRole('dialog', { name: en('mismatch.title') });
    await expect(dialog).toContainText('…123 / …901');
    await expect(dialog.getByRole('button', { name: 'Assign to Miso' })).toBeVisible();
    await expect(
      dialog.getByRole('button', { name: 'Keep Rex and correct its number' }),
    ).toBeVisible();
    await checkPage(page);
    await dialog.getByRole('button', { name: en('mismatch.newPet') }).click();
    await expect(dialog).toBeHidden();
    expect(s0.bk.importPatches.at(-1)).toEqual({
      groups: [{ groupId: 'g1', resolution: 'new_pet' }],
    });
    await expect(page.getByText(en('mismatch.blocking'))).toHaveCount(0);
    await expect(page.getByText(en('group.newPetNote'))).toBeVisible();
    await expect(save(page)).toBeEnabled();
  });

  test('[US-048] [FR-142] new pet from a passport: groups are assigned before confirming and the pet is created only at the confirmation', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend, 'en', {
      proposals: defaultProposals().slice(2),
      importExtra: { target: { kind: 'new_pet' } },
      groups: [{ groupId: 'g1', label: 'Pet 1', labelParams: { index: 1 }, proposalCount: 1 }],
    });
    await page.goto(REVIEW);
    await accept(page, VACC).click();
    await disc3(page).check();
    await expect(page.getByText(en('group.assignRequired'))).toBeVisible();
    await expect(page.getByRole('button', { name: en('confirm.saveNewPet') })).toBeDisabled();
    await page
      .getByLabel(/^Assign this group to/)
      .selectOption({ label: en('group.assignNewPet') });
    await expect(page.getByText(en('group.newPetNote'))).toBeVisible();
    const button = page.getByRole('button', { name: en('confirm.saveNewPet') });
    await expect(button).toBeEnabled();
    expect(s.session.pets.callsTo('POST', /^\/v1\/pets$/)).toEqual([]);
    await button.click();
    await expect(page.getByText(en('confirm.success'))).toBeVisible();
    expect(s.bk.confirms).toHaveLength(1);
  });

  test('[US-047] [FR-134] [FR-120] keep originals is sent with the confirmation; when storage is full, saving without them is offered', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend, 'en', { proposals: defaultProposals().slice(2) });
    s.bk.confirmAnswers.push({
      status: 409,
      body: {
        code: 'LIMIT_REACHED',
        message: 'errors.limitReached',
        details: { limit: 'storage_quota' },
      },
    });
    await page.goto(REVIEW);
    await accept(page, VACC).click();
    const keep = page.getByRole('checkbox', { name: en('confirm.keepOriginals') });
    await keep.click();
    await expect(keep).toBeChecked();
    await expect.poll(() => s.bk.importPatches.at(-1)).toEqual({ keepOriginals: true });
    await disc3(page).check();
    await save(page).click();
    await expect(page.getByText(en('confirm.storageFull'))).toBeVisible();
    expect(s.bk.confirms[0]?.body).toEqual({ disc3: true, keepOriginals: true });
    await checkPage(page);
    await page.getByRole('button', { name: en('reviewScreen.saveWithoutOriginals') }).click();
    await expect(page.getByText(en('confirm.success'))).toBeVisible();
    expect(s.bk.importPatches.at(-1)).toEqual({ keepOriginals: false });
    expect(s.bk.confirms.at(-1)?.body).toEqual({ disc3: true, keepOriginals: false });
  });

  test('[US-047] [FR-143] a vet that is not in the contacts can be added as a new contact', async ({
    page,
    backend,
  }) => {
    const proposals = [
      proposal(
        1,
        'vaccination',
        { date: field(IMPORT_N, '2025-05-02'), vetName: field(IMPORT_N, 'Dr Martin') },
        { vetMatch: { kind: 'none' } },
      ),
    ];
    const s = await setupReview(page, backend, 'en', { proposals });
    await page.goto(REVIEW);
    await card(page, VACC)
      .getByRole('checkbox', { name: 'Add “Dr Martin” as a new contact' })
      .click();
    await expect(
      card(page, VACC).getByRole('checkbox', { name: 'Add “Dr Martin” as a new contact' }),
    ).toBeChecked();
    expect(s.bk.proposalPatches.at(-1)?.body).toEqual({ vetContact: { createContact: true } });
  });

  test('[US-047] [FR-145] the page cannot be loaded: an error with a retry; an expired review says so', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    s.imports.pageUrls.clear();
    await open(page, s);
    if (!wide(page)) await page.getByRole('tab', { name: en('review.tabDocument') }).click();
    await expect(page.getByText(en('review.pageLoadFailed'))).toBeVisible();
    await expect(page.getByRole('button', { name: en('retryLoad') }).first()).toBeVisible();
    s.imports.reviews.delete(iid(IMPORT_N));
    await page.goto(REVIEW);
    await expect(page.getByText(en('review.expiredNote'))).toBeVisible();
    await checkPage(page);
  });

  test('[US-047] [FR-145] nothing could be read: an empty review offers "Enter manually" and discard (R-15), no confirm', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend, 'en', { proposals: [], groups: [] });
    await page.goto(REVIEW);
    await expect(
      page.getByRole('heading', { level: 2, name: en('review.empty.title') }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: en('actions.enterManually') })).toHaveAttribute(
      'href',
      `/app/pets/${s.rex.petId}/records/new`,
    );
    await expect(page.getByRole('checkbox', { name: en('confirm.disc3') })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Save to/ })).toHaveCount(0);
    await checkPage(page);
    await page.getByRole('button', { name: en('discard.button') }).click();
    await page
      .getByRole('dialog', { name: en('discard.title') })
      .getByRole('button', { name: en('discard.confirm') })
      .click();
    await page.waitForURL('**/app/imports');
    await expect(page.getByText(en('discard.done'))).toBeVisible();
    expect(s.bk.discards).toBe(1);
  });

  test('[US-047] [FR-145] a confirmed import is not reviewable again', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend, 'en', { importExtra: { status: 'confirmed' } });
    await page.goto(REVIEW);
    await expect(page.getByText(en('detail.confirmedNote'))).toBeVisible();
    await expect(page.getByRole('link', { name: en('reviewScreen.statusLink') })).toBeVisible();
    void s;
  });

  test('[US-047] [FR-136] [NFR-022] keyboard only: move between fields, check, edit, accept, zoom and confirm with visible focus', async ({
    page,
    backend,
  }) => {
    const s = await setupReview(page, backend);
    await open(page, s);
    const focused = (selector: string): Promise<boolean> =>
      page.evaluate((sel) => document.activeElement?.matches(sel) ?? false, selector);
    const tabTo = async (selector: string): Promise<void> => {
      for (let i = 0; i < 120; i += 1) {
        if (await focused(selector)) return;
        await page.keyboard.press('Tab');
      }
      throw new Error(`Tab never reached ${selector}`);
    };
    const rowName = (): Promise<string | null | undefined> =>
      page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.field);
    await proposalsPane(page);
    // 1. Reach the field list (roving focus: one Tab stop), move with the arrows.
    await tabTo('li[data-roving-row]');
    for (let i = 0; i < 8 && (await rowName()) !== 'batch'; i += 1) {
      await page.keyboard.press('ArrowDown');
    }
    expect(await rowName()).toBe('batch');
    // The focus is visible (an outline or a ring).
    const outline = await page.evaluate(() => {
      const style = getComputedStyle(document.activeElement ?? document.body);
      return `${style.outlineStyle}|${style.outlineWidth}|${style.boxShadow}`;
    });
    expect(outline).not.toMatch(/^none\|0px\|none$/);
    // 2. Space checks the flagged field.
    await page.keyboard.press('Space');
    await expect(
      row(page, RABIES, 'batch').getByRole('button', { name: /^I checked Batch/ }),
    ).toHaveAttribute('aria-pressed', 'true');
    // 3. Enter edits, Enter saves, the focus comes back to the row.
    await page.keyboard.press('ArrowUp');
    expect(await rowName()).toBe('product');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('textbox', { name: 'Edit Product' })).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Nobivac Rabies 2');
    await page.keyboard.press('Enter');
    await expect(row(page, RABIES, 'product')).toContainText('Nobivac Rabies 2');
    await expect.poll(rowName).toBe('product');
    // 4. Accept the record with the keyboard.
    await tabTo('button[aria-label^="Accept: Rabies"]');
    await page.keyboard.press('Enter');
    await expect(card(page, RABIES)).toHaveAttribute('data-decision', 'accepted');
    // 5. "Accept all remaining", DISC-3, save: reached by Tab, activated by Enter or Space.
    const tabToText = async (text: string): Promise<void> => {
      for (let i = 0; i < 120; i += 1) {
        const hit = await page.evaluate((t) => {
          const el = document.activeElement as HTMLInputElement | null;
          return (el?.labels?.[0]?.textContent ?? el?.textContent ?? '').trim().startsWith(t);
        }, text);
        if (hit) return;
        await page.keyboard.press('Tab');
      }
      throw new Error(`Tab never reached "${text}"`);
    };
    await tabToText(en('decision.acceptAllRemaining'));
    await page.keyboard.press('Enter');
    await expect(card(page, VACC)).toHaveAttribute('data-decision', 'accepted');
    await tabToText(en('confirm.disc3'));
    await page.keyboard.press('Space');
    await expect(disc3(page)).toBeChecked();
    await tabToText('Save to Rex');
    await page.keyboard.press('Enter');
    await expect(page.getByText(en('confirm.success'))).toBeVisible();
    expect(s.bk.confirms).toHaveLength(1);
  });

  test('[US-047] [NFR-022] keyboard zoom of the source page: + - 0 scoped to the document pane', async ({
    page,
    backend,
  }) => {
    test.skip(!wide(page), 'The two panes are both reachable by Tab only on the desktop layout');
    const s = await setupReview(page, backend);
    await open(page, s);
    const frame = page.getByRole('region', { name: en('review.document') });
    await frame.focus();
    await page.keyboard.press('+');
    await expect(page.locator('.imports-doc .ui-zoom--150')).toHaveCount(1);
    await page.keyboard.press('+');
    await expect(page.locator('.imports-doc .ui-zoom--200')).toHaveCount(1);
    await page.keyboard.press('-');
    await expect(page.locator('.imports-doc .ui-zoom--150')).toHaveCount(1);
    await page.keyboard.press('0');
    await expect(page.locator('.imports-doc .ui-zoom--100')).toHaveCount(1);
    void fileIdOf;
  });
});

for (const lang of ['en', 'fr'] as const satisfies readonly Lang[]) {
  test(`[US-047] [NFR-022] [NFR-023] the review passes axe at this width in ${lang}, with a flagged field, a duplicate and a mismatch`, async ({
    page,
    backend,
  }) => {
    const proposals = defaultProposals();
    proposals[2] = {
      ...proposals[2],
      duplicateOf: { recordId: '01JCCCCCCCCCCCCCCCCCCCCC01', date: '2025-05-02' },
    };
    const s = await setupReview(page, backend, lang, {
      proposals,
      groups: [
        {
          groupId: 'g1',
          label: 'Pet 1',
          labelParams: { index: 1, chipSuffix: '901' },
          proposalCount: 3,
          assignment: { kind: 'new_pet' },
          mismatch: { targetNumberSuffix: '123', documentNumberSuffix: '901' },
        },
      ],
    });
    void s;
    await page.goto(REVIEW);
    await expect(
      page.getByRole('heading', { level: 1, name: tr(lang, 'imports', 'review.title') }),
    ).toBeVisible();
    await expect(page.getByRole('article').first()).toBeVisible();
    await checkPage(page);
    await page.getByRole('button', { name: tr(lang, 'imports', 'reviewScreen.resolve') }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await checkPage(page);
  });
}
