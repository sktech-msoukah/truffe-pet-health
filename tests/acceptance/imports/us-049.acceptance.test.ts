import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  acceptProposal,
  confirmUntilDone,
  decideReminderProposal,
  deleteSeriesQuietly,
  fixedPet,
  fixture,
  getCalendar,
  getSeries,
  listReminderProposals,
  mustReview,
  plus,
  pollUntil,
  proposalsOf,
  rejectProposal,
  runImport,
  startImports,
  todayOf,
  trackConfirmed,
  whenFake,
  type ImportsSuite,
  type ReminderProposalView,
} from './helpers.ts';

/**
 * [US-049] [FR-146] [FR-147] Right reminders after an import, on dev with the FAKE extractor (T036).
 * The fake fixtures are fixed: the rabies page is valid until 2027-05-09 and the "other vaccination" page until
 * 2027-03-20, so the booster dates are those (the spec's "today + 60 days" would need a file whose SHA-256 is in the
 * fixture index). The suite works only while those dates are still in the future and skips the booster steps
 * otherwise (a past validity proposes nothing: asserted instead). The fixtures hold no deworming interval and no
 * running prescription course, so "Dose reminders", "Written interval" and "No proposal without data" are
 * unit-tested (services/api/src/imports/reminder-proposals.test.ts) and the 2025 prescription is asserted to
 * propose no dose reminder here. Reminders and records created here are deleted at the end.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-049 acceptance skipped: set RUN_ACCEPTANCE=1.');

const RABIES_VALID_UNTIL = '2027-05-09';
const OTHER_VALID_UNTIL = '2027-03-20';

describe.skipIf(!enabled)('US-049 acceptance (dev, fake extractor)', { timeout: 900_000 }, () => {
  let suite: ImportsSuite;
  let rexId = '';
  const today = todayOf();
  const mode = () => suite?.mode;
  const target = () => ({ kind: 'pet', petId: rexId }) as const;
  const rabiesFuture = today < RABIES_VALID_UNTIL;
  const otherFuture = today < OTHER_VALID_UNTIL;

  beforeAll(async () => {
    suite = await startImports('r7f');
    if (suite.mode.ok) rexId = await fixedPet(suite.s, 'Rex');
  });
  afterAll(async () => {
    await suite?.records.cleanup();
    await suite?.imports.cleanup();
  });

  /** Imports the two vaccination pages with the given duplicate action, accepts both and confirms. */
  async function confirmedImport(label: string, duplicateAction?: 'add') {
    const { s } = suite;
    const done = await runImport(
      suite,
      {
        target: target(),
        files: [fixture('passport-legacy-rabies.png'), fixture('stamped-batch.png')],
      },
      label,
    );
    const review = await mustReview(s, done.importId);
    for (const p of review.proposals) {
      const extra =
        duplicateAction !== undefined && p.duplicateOf !== undefined ? { duplicateAction } : {};
      const res = await acceptProposal(s, done.importId, p, extra);
      expect(res.ok, `${label}: ${JSON.stringify(res.error)}`).toBe(true);
    }
    const res = await confirmUntilDone(s, done.importId, { disc3: true, keepOriginals: false });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await trackConfirmed(suite, done.importId, () => rexId);
    const props = await listReminderProposals(s, done.importId);
    expect(props.status).toBe(200);
    return { done, items: props.body.items, confirmed: res.body };
  }

  const byTitle = (items: ReminderProposalView[], re: RegExp): ReminderProposalView | undefined =>
    items.find((i) => re.test(i.title));
  const trackSeries = (id: string | undefined): void => {
    if (id !== undefined) suite.records.trackSeries(id);
  };

  let first: Awaited<ReturnType<typeof confirmedImport>> | undefined;
  let rabiesSeriesId = '';

  it(
    '[US-049] [FR-146] Booster proposal: a confirmed rabies vaccination proposes "Rabies booster" on its valid-until date with lead times 60, 30 and 7, and accepting it puts it in the calendar',
    whenFake(mode, async () => {
      if (!rabiesFuture) {
        console.warn(
          '[T036] US-049: the fixture validity is past; booster steps skipped (see "Past validity").',
        );
        const past = await confirmedImport('past validity');
        expect(
          past.items.some((i) => i.kind === 'booster' && i.dueDate === RABIES_VALID_UNTIL),
        ).toBe(false);
        return;
      }
      first = await confirmedImport('booster proposals');
      const { s } = suite;
      const rabies = byTitle(first.items, /rabies booster|rappel antirabique/i);
      expect(rabies, JSON.stringify(first.items)).toBeDefined();
      expect(rabies).toMatchObject({
        kind: 'booster',
        action: 'create',
        dueDate: RABIES_VALID_UNTIL,
        decision: 'undecided',
      });
      expect(rabies?.leadDays).toEqual([60, 30, 7]);
      // Nothing is in the calendar until the proposal is accepted.
      const window = (): Promise<string[]> =>
        getCalendar(s, plus(RABIES_VALID_UNTIL, -1), RABIES_VALID_UNTIL, { petIds: [rexId] }).then(
          (r) =>
            r.body.items
              .filter((i) => /rabies booster|rappel antirabique/i.test(i.title))
              .map((i) => i.dueDate),
        );
      expect(await window()).toEqual([]);
      const accepted = await decideReminderProposal(
        s,
        first.done.importId,
        rabies!.reminderProposalId,
        { decision: 'accepted' },
      );
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
      expect(accepted.body.decision).toBe('accepted');
      rabiesSeriesId = accepted.body.createdSeriesId ?? '';
      expect(rabiesSeriesId).not.toBe('');
      trackSeries(rabiesSeriesId);
      expect(
        await pollUntil(
          'booster in the calendar',
          async () => ((await window()).length > 0 ? true : undefined),
          20_000,
          2_000,
        ),
      ).toBe(true);
      // Idempotent: the same decision again answers 200 with the same series; another decision is refused.
      const again = await decideReminderProposal(
        s,
        first.done.importId,
        rabies!.reminderProposalId,
        { decision: 'accepted' },
      );
      expect(again.status).toBe(200);
      expect(again.body.createdSeriesId).toBe(rabiesSeriesId);
      const other = await decideReminderProposal(
        s,
        first.done.importId,
        rabies!.reminderProposalId,
        { decision: 'declined' },
      );
      expect(other.status).toBe(409);
      expect(other.body.details?.reason).toBe('already_decided');
      const series = await getSeries(s, rabiesSeriesId);
      expect(series.body.series.leadDays).toEqual([60, 30, 7]);
    }),
  );

  it(
    '[US-049] [FR-146] [CL-28] Edit a proposal: the due date and lead times I change are the ones the reminder is created with',
    whenFake(mode, async () => {
      if (first === undefined || !otherFuture)
        return void console.warn(
          '[T036] US-049: edit step skipped (no proposal or past validity).',
        );
      const { s } = suite;
      const other = first.items.find(
        (i) => i.kind === 'booster' && !/rabies booster|rappel antirabique/i.test(i.title),
      );
      expect(other, JSON.stringify(first.items)).toBeDefined();
      expect(other?.dueDate).toBe(OTHER_VALID_UNTIL);
      const newDue = plus(OTHER_VALID_UNTIL, 1);
      const res = await decideReminderProposal(s, first.done.importId, other!.reminderProposalId, {
        decision: 'accepted',
        edits: { dueDate: newDue, leadDays: [14, 3], title: 'Booster edited by owner' },
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      trackSeries(res.body.createdSeriesId);
      const series = await getSeries(s, res.body.createdSeriesId ?? '');
      expect(series.body.series.leadDays).toEqual([14, 3]);
      expect(series.body.series.title).toBe('Booster edited by owner');
      expect(series.body.current?.dueDate).toBe(newDue);
    }),
  );

  it(
    '[US-049] [FR-147] Existing reminder updated: with a manual reminder 3 days from the booster, I am offered to update it instead of adding a second one',
    whenFake(mode, async () => {
      if (!rabiesFuture)
        return void console.warn('[T036] US-049: update step skipped (past validity).');
      const { s } = suite;
      // The reminder accepted above is itself an equivalent of the rabies booster: remove it, then plant a manual one.
      if (rabiesSeriesId !== '') {
        await deleteSeriesQuietly(s, rabiesSeriesId);
      }
      const manual = await suite.records.reminderOk({
        petId: rexId,
        title: 'Rage',
        category: 'vaccination',
        dueDate: plus(RABIES_VALID_UNTIL, 3),
        leadDays: [],
      });
      const run = await confirmedImport('update proposal', 'add');
      const proposal = byTitle(run.items, /rabies booster|rappel antirabique/i);
      expect(proposal, JSON.stringify(run.items)).toBeDefined();
      expect(proposal).toMatchObject({ action: 'update', dueDate: RABIES_VALID_UNTIL });
      expect(proposal?.existing).toMatchObject({ seriesId: manual.series.seriesId, title: 'Rage' });
      const accepted = await decideReminderProposal(
        s,
        run.done.importId,
        proposal!.reminderProposalId,
        { decision: 'accepted' },
      );
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
      const after = await getSeries(s, manual.series.seriesId);
      expect(after.body.current?.dueDate).toBe(RABIES_VALID_UNTIL); // updated, not duplicated
      const cal = await getCalendar(
        s,
        plus(RABIES_VALID_UNTIL, -10),
        plus(RABIES_VALID_UNTIL, 10),
        { petIds: [rexId] },
      );
      const rabiesLike = cal.body.items.filter(
        (i) => i.category === 'vaccination' && i.dueDate === RABIES_VALID_UNTIL,
      );
      expect(rabiesLike.filter((i) => i.seriesId === manual.series.seriesId)).toHaveLength(1);
    }),
  );

  it(
    '[US-049] [FR-146] Declined and no dose reminder for an ended course: declining every proposal creates no reminder, and the 2025 prescription proposes no doses',
    whenFake(mode, async () => {
      const { s } = suite;
      const before = await getCalendar(
        s,
        plus(OTHER_VALID_UNTIL, -1),
        plus(RABIES_VALID_UNTIL, 3),
        { petIds: [rexId] },
      );
      const done = await runImport(
        suite,
        {
          target: target(),
          files: [
            fixture('passport-legacy-rabies.png'),
            fixture('stamped-batch.png'),
            fixture('prescription-2p.pdf'),
          ],
        },
        'decline all',
      );
      const review = await mustReview(s, done.importId);
      let accepted = 0;
      for (const p of review.proposals) {
        const res = await acceptProposal(
          s,
          done.importId,
          p,
          p.duplicateOf ? { duplicateAction: 'add' } : {},
        );
        if (res.ok) accepted += 1;
        else {
          const rej = await rejectProposal(s, done.importId, res.proposal ?? p);
          expect(rej.ok, JSON.stringify(rej.error)).toBe(true);
        }
      }
      expect(accepted).toBeGreaterThan(0);
      const res = await confirmUntilDone(s, done.importId, { disc3: true, keepOriginals: false });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      await trackConfirmed(suite, done.importId, () => rexId);
      const props = await listReminderProposals(s, done.importId);
      expect(props.body.items.some((i) => i.kind === 'doses')).toBe(false); // the course ended in June 2025
      expect(proposalsOf(review, 'prescription').length).toBeGreaterThan(0);
      for (const item of props.body.items) {
        const r = await decideReminderProposal(s, done.importId, item.reminderProposalId, {
          decision: 'declined',
        });
        expect(r.status).toBe(200);
        expect(r.body.decision).toBe('declined');
        expect(r.body.createdSeriesId).toBeUndefined();
      }
      const after = await getCalendar(s, plus(OTHER_VALID_UNTIL, -1), plus(RABIES_VALID_UNTIL, 3), {
        petIds: [rexId],
      });
      expect(after.body.items.length).toBe(before.body.items.length);
      const decided = await listReminderProposals(s, done.importId);
      expect(decided.body.items.every((i) => i.decision === 'declined')).toBe(true);
    }),
  );
});
