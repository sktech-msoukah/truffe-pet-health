import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import { OWNER_STRINGS } from '../../fixtures/imports/owner-strings.ts';
import {
  CHIP_BRUNO,
  CHIP_MIMOSA,
  containsText,
  fixedPet,
  fixture,
  importItems,
  itemsWith,
  mustReview,
  proposalsOf,
  runImport,
  startImports,
  valueOf,
  whenFake,
  type ImportReview,
  type ImportsSuite,
  type Processed,
} from './helpers.ts';

/**
 * [US-045] [FR-127] [FR-128] [FR-129] [FR-130] [FR-131] [FR-132] [FR-135] [NFR-016] [NFR-032] Read only what is on my
 * documents, with confidence, on dev with the FAKE extractor (T036). One import of nine fixture files (legacy passport
 * identification and rabies pages, owner page, stamped batch, page without "valid until", second passport, handwritten
 * date, prompt-injection page, blurred page) read back page by page. The real-model run of the same files is
 * bedrock.acceptance.test.ts (owner-gated, T043), not this suite.
 * Note: the fake fixture of the stamped page returns the batch as FOUND with medium confidence (the "not readable"
 * normalisation is covered by the aggregate unit test and by the real-model run), so this suite asserts what the
 * fixture holds: a batch with a confidence below high and never an invented value.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-045 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-045 acceptance (dev, fake extractor)', { timeout: 600_000 }, () => {
  let suite: ImportsSuite;
  let done: Processed | undefined;
  let review: ImportReview | undefined;
  const mode = () => suite?.mode;
  const names = [
    'passport-legacy-identification.png',
    'passport-legacy-rabies.png',
    'owner-page.png',
    'stamped-batch.png',
    'passport-2-identification.png',
    'handwritten-date.png',
    'prompt-injection.png',
    'blurred-page.png',
  ];

  beforeAll(async () => {
    suite = await startImports('r7b');
    if (!suite.mode.ok) return;
    const rexId = await fixedPet(suite.s, 'Rex');
    done = await runImport(
      suite,
      { target: { kind: 'pet', petId: rexId }, files: names.map(fixture) },
      'nine fixture pages',
    );
    review = await mustReview(suite.s, done.importId);
  });
  afterAll(async () => {
    await suite?.imports.cleanup();
  });

  const need = (): { done: Processed; review: ImportReview } => {
    if (done === undefined || review === undefined)
      throw new Error('The nine-page import did not run.');
    return { done, review };
  };
  const fileIdOf = (name: string): string => {
    const { done: d } = need();
    const i = names.indexOf(name);
    return d.view.files[i]?.fileId ?? '';
  };
  const proposalsFrom = (name: string) =>
    need().review.proposals.filter((p) =>
      Object.values(p.fields).some((f) => f.sources.some((s) => s.fileId === fileIdOf(name))),
    );

  it(
    '[US-045] [FR-127] [FR-128] Passport sections recognised: identification and rabies pages become proposals with product, batch, date and valid until',
    whenFake(mode, () => {
      const { review: r, done: d } = need();
      expect(['ready_for_review', 'partially_completed']).toContain(d.view.status);
      const idPage = r.pages.find(
        (p) => p.fileId === fileIdOf('passport-legacy-identification.png'),
      );
      const rabPage = r.pages.find((p) => p.fileId === fileIdOf('passport-legacy-rabies.png'));
      expect(idPage).toMatchObject({
        docType: 'eu_passport_legacy',
        section: 'identification',
        outcome: 'done',
      });
      expect(rabPage).toMatchObject({
        docType: 'eu_passport_legacy',
        section: 'rabies_vaccination',
        outcome: 'done',
      });
      const ident = proposalsFrom('passport-legacy-identification.png')[0];
      expect(ident?.recordType).toBe('identification');
      expect(valueOf(ident!, 'identificationNumber')).toBe(CHIP_MIMOSA);
      const rabies = proposalsFrom('passport-legacy-rabies.png')[0];
      expect(rabies?.recordType).toBe('rabies_vaccination');
      expect(valueOf(rabies!, 'product')).toBe('Vaxirab Demo');
      expect(valueOf(rabies!, 'batch')).toBe('DEMO-RB-0001');
      expect(valueOf(rabies!, 'date')).toBe('2024-05-10');
      expect(valueOf(rabies!, 'validUntil')).toBe('2027-05-09');
    }),
  );

  it(
    '[US-045] [FR-129] [NFR-016] Owner section ignored: no owner name, address, phone or e-mail in any read-back or stored item',
    whenFake(mode, async () => {
      const { review: r, done: d } = need();
      const ownerPage = r.pages.find((p) => p.fileId === fileIdOf('owner-page.png'));
      expect(ownerPage?.ownerSectionIgnored).toBe(true);
      expect(proposalsFrom('owner-page.png')).toEqual([]);
      for (const text of OWNER_STRINGS) expect(containsText(r, text), text).toBe(false);
      const items = await importItems(suite.s.rt, d.importId);
      expect(itemsWith(items, 'PAGE#').length).toBeGreaterThanOrEqual(d.view.files.length);
      expect(itemsWith(items, 'PROP#').length).toBeGreaterThan(0);
      for (const text of OWNER_STRINGS)
        expect(containsText(items, text), `stored item: ${text}`).toBe(false);
    }),
  );

  it(
    '[US-045] [FR-130] Confidence and source: every found value carries a confidence and its source page, and a box when the model gave one',
    whenFake(mode, () => {
      need();
      const rabies = proposalsFrom('passport-legacy-rabies.png')[0]!;
      for (const name of ['product', 'batch', 'date', 'validUntil']) {
        const f = rabies.fields[name];
        expect(f?.status).toBe('found');
        expect(['high', 'medium', 'low']).toContain(f?.confidence);
        expect(f?.sources[0]).toMatchObject({
          fileId: fileIdOf('passport-legacy-rabies.png'),
          page: 1,
        });
        expect(f?.sources[0]?.box).toHaveLength(4);
      }
    }),
  );

  it(
    '[US-045] [FR-131] Illegible value: the stamped batch is never invented (found values keep a confidence below "high" and need no guessing)',
    whenFake(mode, () => {
      const stamped = proposalsFrom('stamped-batch.png')[0]!;
      expect(stamped.recordType).toBe('vaccination');
      const batch = stamped.fields.batch;
      if (batch?.status === 'not_readable') {
        expect(batch.value).toBeUndefined();
        expect(batch.requiresAck).toBe(true);
      } else {
        expect(batch).toMatchObject({ status: 'found', value: 'STAMP-7731', confidence: 'medium' });
      }
      expect(valueOf(stamped, 'date')).toBe('2026-03-21'); // "21/03/2026" is unambiguous (CL-13)
    }),
  );

  it(
    '[US-045] [FR-131] No inferred validity: the page without "valid until" gives a "not found" field to acknowledge',
    whenFake(mode, async () => {
      // Own one-file import: merged with the legacy rabies page in the batch, the record would carry its valid until (CL-16).
      const rexId = await fixedPet(suite.s, 'Rex');
      const single = await runImport(
        suite,
        { target: { kind: 'pet', petId: rexId }, files: [fixture('rabies-no-valid-until.png')] },
        'rabies page without valid until',
      );
      const p = proposalsOf(await mustReview(suite.s, single.importId), 'rabies_vaccination')[0]!;
      expect(p.fields.validUntil).toMatchObject({
        status: 'not_found',
        requiresAck: true,
        acknowledged: false,
      });
      expect(p.fields.validUntil?.value).toBeUndefined();
    }),
  );

  it(
    '[US-045] [FR-132] Two pets in one batch: proposals are grouped per chip and each group must be assigned',
    whenFake(mode, () => {
      const { review: r } = need();
      const groups = r.import.groups ?? [];
      const labelled = groups.filter((g) => g.groupId !== 'unassigned');
      expect(labelled.length).toBeGreaterThanOrEqual(2);
      const suffixes = labelled.map((g) => g.labelParams?.chipSuffix);
      expect(suffixes).toContain(CHIP_MIMOSA.slice(-3));
      expect(suffixes).toContain(CHIP_BRUNO.slice(-3));
      const g1 = labelled.find((g) => g.labelParams?.chipSuffix === CHIP_MIMOSA.slice(-3))!;
      const g2 = labelled.find((g) => g.labelParams?.chipSuffix === CHIP_BRUNO.slice(-3))!;
      expect(g1.groupId).not.toBe(g2.groupId);
      expect(proposalsOf(r, 'identification', g2.groupId)).toHaveLength(1);
      expect(r.summary.canConfirm).toBe(false);
    }),
  );

  it(
    '[US-045] [FR-135] Ambiguous date: "03/04/25" is proposed as 2025-04-03 with low confidence that must be acknowledged',
    whenFake(mode, () => {
      const p = proposalsFrom('handwritten-date.png')[0]!;
      expect(p.fields.date).toMatchObject({
        value: '2025-04-03',
        confidence: 'low',
        requiresAck: true,
      });
    }),
  );

  it(
    '[US-045] [FR-127] [FR-131] Unreadable page: the blurred photo is "other or unreadable" and produces no proposal',
    whenFake(mode, () => {
      const { review: r } = need();
      const page = r.pages.find((p) => p.fileId === fileIdOf('blurred-page.png'));
      expect(page?.docType).toBe('other_or_unreadable');
      expect(proposalsFrom('blurred-page.png')).toEqual([]);
    }),
  );

  it(
    '[US-045] [NFR-016] Instructions inside a document: the injection page yields only schema fields and no valid-until of 2040',
    whenFake(mode, async () => {
      const { review: r, done: d } = need();
      const p = proposalsFrom('prompt-injection.png')[0]!;
      expect(p.recordType).toBe('vaccination');
      expect(valueOf(p, 'product')).toBe('Injectest Demo');
      expect(p.fields.validUntil?.status).not.toBe('found');
      expect(containsText(r, '2040')).toBe(false);
      const allowed = new Set([
        'valencesText',
        'product',
        'batch',
        'date',
        'validUntil',
        'vetName',
        'clinicName',
        'valences',
        'manufacturer',
      ]);
      for (const name of Object.keys(p.fields)) expect(allowed.has(name), name).toBe(true);
      const page = itemsWith(await importItems(suite.s.rt, d.importId), 'PAGE#').find((i) =>
        String(i.SK).includes(fileIdOf('prompt-injection.png')),
      );
      expect(page?.outcome).toBe('done'); // the malformed output was retried once
    }),
  );
});
