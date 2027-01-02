import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SUMMARY_SECTIONS, type SummarySection } from '@truffe-pet-health/shared/api/reports';
import { resources } from '@truffe-pet-health/shared/i18n';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as PdfJs from 'pdfjs-dist/legacy/build/pdf.mjs';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  STAFF_BOOTSTRAP_MESSAGE,
  cleanupMain,
  createPet,
  fixture,
  issueCodes,
  mustReview,
  plus,
  proposalsOf,
  runImport,
  spendImportCreate,
  staffBootstrapEnabled,
  staffReq,
  startImports,
  startStaff,
  sub,
  todayOf,
  token,
  valueOf,
  whenFake,
  ZONE,
  type GovErr,
  type ImportsSuite,
  type PetsSuite,
  type StaffSession,
} from '../governance/helpers.ts';
import { assertDevTable } from '../travel/helpers.ts';

/**
 * [US-059] [FR-177] [FR-178] [FR-179] [FR-180] [NFR-010] [NFR-011] [NFR-022] Health summary PDF on dev (T054, CL-31, run
 * in T058). `POST /v1/pets/{petId}/summary` is synchronous, returns the PDF as a binary body and stores nothing.
 * Opt-in: RUN_ACCEPTANCE=1. The foreign-account 404 and the 429 need the staff user of the run
 * (ACCEPTANCE_STAFF_BOOTSTRAP=1, OQ-7): they are skipped with a message otherwise.
 *
 * Users: 0 sign-ups when an earlier suite left the main user (`startImports`) and the staff user (`startStaff`); a
 * missing one is created by the shared helpers (never more than 2 users per run). No second throw-away user.
 * Data: ONE dedicated dog (not Rex: an earlier 007 suite may have confirmed the fake-extractor product on Rex), with one
 * vaccination, one antiparasitic, one allergy and one completed visit, and ONE fake-extractor import left in
 * `ready_for_review`. Everything is deleted in afterAll (import discarded, records, pet). No Bedrock call: the import
 * test is skipped unless the extractor mode is `fake` (`whenFake`).
 * Rate limit (`summary-pdf-sub`, 20 per hour and account, fail closed): the main user sends at most 4 PDF requests per
 * run (persisted counter, budget 14 per hour); the staff user is the "other account" of the 404 and is driven over the
 * limit by the 429 step (it keeps no summary allowance for up to one hour; it uses no other summary route).
 * Every request has a 30 s timeout. No poll. Every e-mail here is a QA address of the helpers (never a real one).
 */
const enabled = isAcceptanceEnabled();
const bootstrapped = staffBootstrapEnabled();
if (!enabled) {
  console.warn('[T054] US-059 acceptance skipped: set RUN_ACCEPTANCE=1.');
} else if (!bootstrapped) {
  console.warn(
    `[T054] US-059 foreign-account 404 and 429 steps skipped: ${STAFF_BOOTSTRAP_MESSAGE}`,
  );
}

const SUMMARY_PATH = (petId: string): string => `/v1/pets/${petId}/summary`;
const OWNER_NAME = 'Qa Owner Eleven';
const OWNER_PHONE = '+33 6 00 00 11 11';
const VAX = 'Qa011 Vaccine';
const ANTIPARASITIC = 'Qa011 Antiparasitic';
const ALLERGY = 'Qa011 allergy';
const VISIT_REASON = 'Qa011 checkup';
const PET_NAME = 'QaSummary';
/** Calls per hour the main user may spend on this suite (limit 20, the other suites never call the route). */
const MAIN_BUDGET = 14;
const RATE_LIMIT = 20;

const BUDGET_FILE = fileURLToPath(
  new URL('../../../.tmp/acceptance-011-summary-budget.json', import.meta.url),
);

interface BudgetState {
  sub: string;
  since: number;
  count: number;
}

/** Counts one PDF request of the main user for the hour (persisted) and throws when the run would pass the budget. */
function spendSummary(owner: string, label: string): void {
  let state: BudgetState = { sub: owner, since: Date.now(), count: 0 };
  if (existsSync(BUDGET_FILE)) {
    try {
      const saved = JSON.parse(readFileSync(BUDGET_FILE, 'utf8')) as BudgetState;
      if (saved.sub === owner && Date.now() - saved.since < 3_600_000) state = saved;
    } catch {
      // a corrupt counter starts again
    }
  }
  if (state.count + 1 > MAIN_BUDGET)
    throw new Error(
      `Summary budget exhausted (${MAIN_BUDGET} per hour; limit ${RATE_LIMIT}); refused "${label}". Run again later.`,
    );
  state = { ...state, count: state.count + 1 };
  mkdirSync(dirname(BUDGET_FILE), { recursive: true });
  writeFileSync(BUDGET_FILE, JSON.stringify(state), 'utf8');
}

interface SummaryCall {
  readonly status: number;
  readonly headers: Headers;
  readonly bytes: Uint8Array;
  /** JSON body of an error answer (undefined for a PDF). */
  readonly json: (GovErr & { issues?: unknown }) | undefined;
}

/** Binary-safe call of the summary route (the shared `api` client reads the body as text). */
async function callSummary(s: PetsSuite, petId: string, body: unknown): Promise<SummaryCall> {
  const res = await fetch(`${s.rt.apiUrl}${SUMMARY_PATH(petId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token(s)}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const bytes = new Uint8Array(await res.arrayBuffer());
  const type = res.headers.get('content-type') ?? '';
  const json = type.includes('json')
    ? (JSON.parse(Buffer.from(bytes).toString('utf8')) as GovErr)
    : undefined;
  return { status: res.status, headers: res.headers, bytes, json };
}

interface ParsedPdf {
  readonly text: string;
  readonly raw: string;
  readonly title: string | undefined;
}

const squash = (v: string): string => v.replace(/\s+/g, ' ').trim();

let pdfjs: typeof PdfJs | undefined;

/** Text, raw bytes (latin1) and title of a PDF, with pdfjs-dist (already a dependency of the API package). */
async function parsePdf(bytes: Uint8Array): Promise<ParsedPdf> {
  pdfjs ??= await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const content = await (await doc.getPage(i)).getTextContent();
      pages.push(squash(content.items.map((it) => ('str' in it ? it.str : '')).join(' ')));
    }
    const info = (await doc.getMetadata()).info as { Title?: string };
    return {
      text: pages.join(' '),
      raw: Buffer.from(bytes).toString('latin1'),
      title: info.Title,
    };
  } finally {
    await task.destroy();
  }
}

const ALL: SummarySection[] = [...SUMMARY_SECTIONS];

describe.skipIf(!enabled)(
  'US-059 health summary PDF acceptance (dev)',
  { timeout: 600_000 },
  () => {
    let suite: ImportsSuite;
    let s: PetsSuite;
    let petId = '';
    const mode = () => suite?.mode;
    const en = resources.en.reports;
    const fr = resources.fr.reports;

    /** One PDF request of the main user, counted against the hourly budget. */
    const generate = async (body: unknown, label: string): Promise<SummaryCall> => {
      spendSummary(sub(s), label);
      return callSummary(s, petId, body);
    };

    const expectPdf = (res: SummaryCall): void => {
      expect(res.status, JSON.stringify(res.json)).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/pdf');
      expect(res.headers.get('content-disposition')).toContain('attachment');
      expect(Buffer.from(res.bytes.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
    };

    beforeAll(async () => {
      suite = await startImports('r11a');
      s = suite.s;
      assertDevTable(s.rt);
      const created = await createPet(s, { name: PET_NAME, species: 'dog' });
      if (created.status !== 201)
        throw new Error(`Pet create answered ${created.status}: ${JSON.stringify(created.body)}`);
      petId = created.body.pet.petId;
      const today = todayOf(ZONE);
      await suite.records.createOk(petId, {
        category: 'vaccination',
        date: plus(today, -30),
        valences: ['rabies'],
        booster: null,
        product: VAX,
        validUntil: plus(today, 335),
      });
      await suite.records.createOk(petId, {
        category: 'antiparasitic',
        date: plus(today, -20),
        type: 'external',
        product: ANTIPARASITIC,
        administeredBy: 'owner',
      });
      await suite.records.createOk(petId, {
        category: 'condition',
        name: ALLERGY,
        conditionType: 'allergy',
        since: '2025-01',
      });
      await suite.records.createOk(petId, {
        category: 'visit',
        status: 'completed',
        date: plus(today, -40),
        visitType: 'check_up',
        reason: VISIT_REASON,
        vetName: 'Dr Qa',
      });
    }, 300_000);

    afterAll(async () => {
      await suite?.imports.cleanup();
      await suite?.records.cleanup();
      await cleanupMain(s);
    }, 300_000);

    it('[US-059] [FR-177] [FR-178] [FR-179] English PDF with only the chosen sections, no owner block, generation date and DISC-6', async () => {
      const chosen: SummarySection[] = ['vaccinations', 'conditions', 'contacts'];
      const res = await generate({ language: 'en', sections: chosen }, 'english subset');
      expectPdf(res);
      const pdf = await parsePdf(res.bytes);
      expect(pdf.title ?? '').not.toBe('');
      for (const id of chosen) expect(pdf.text, id).toContain(en.sections[id]);
      for (const id of ALL.filter((x) => !chosen.includes(x)))
        expect(pdf.text, `not chosen: ${id}`).not.toContain(en.sections[id]);
      expect(pdf.text).toContain(VAX);
      expect(pdf.text).toContain(ALLERGY);
      expect(pdf.text).not.toContain(ANTIPARASITIC);
      expect(pdf.text).not.toContain(VISIT_REASON);
      expect(pdf.text).not.toContain(squash(en.pdf.owner + ' ' + en.pdf.ownerName));
      expect(pdf.text).not.toContain(OWNER_NAME);
      expect(pdf.text).toContain(squash(en.pdf.disc6));
      expect(pdf.text).toMatch(
        /Generated on \d{4}-\d{2}-\d{2}|Generated on \d{1,2}\/\d{1,2}|Generated on/,
      );
      expect(pdf.text).toContain('Health summary');
    });

    it('[US-059] [FR-177] [FR-178] Every section in the FR-177 order, visits default period, and the owner block typed in the request only', async () => {
      const res = await generate(
        {
          language: 'en',
          sections: ALL,
          owner: { name: OWNER_NAME, phone: OWNER_PHONE },
        },
        'all sections with owner',
      );
      expectPdf(res);
      const pdf = await parsePdf(res.bytes);
      const positions = ALL.map((id) => pdf.text.indexOf(en.sections[id]));
      for (const p of positions) expect(p).toBeGreaterThan(-1);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
      for (const v of [PET_NAME, VAX, ANTIPARASITIC, ALLERGY, VISIT_REASON])
        expect(pdf.text).toContain(v);
      expect(pdf.text).toContain(OWNER_NAME);
      expect(pdf.text).toContain(OWNER_PHONE);
      // Typed, never stored: a second request without the owner block shows nothing of it.
      const again = await generate(
        { language: 'en', sections: ['identification'] },
        'owner not kept',
      );
      expectPdf(again);
      const second = await parsePdf(again.bytes);
      expect(second.text).not.toContain(OWNER_NAME);
      expect(second.text).not.toContain(OWNER_PHONE);
    });

    it('[US-059] [FR-178] French PDF: every label and the DISC-6 footer in French, independent of the interface', async () => {
      const res = await generate({ language: 'fr', sections: ALL }, 'french');
      expectPdf(res);
      const pdf = await parsePdf(res.bytes);
      for (const id of ALL) expect(pdf.text, id).toContain(fr.sections[id]);
      expect(pdf.text).toContain(squash(fr.pdf.disc6));
      expect(pdf.text).toContain('Résumé de santé');
      expect(pdf.text).not.toContain('Health summary');
      expect(pdf.text).not.toContain(squash(en.pdf.disc6));
      expect(pdf.text).toMatch(/Page 1 sur \d+/);
    });

    it(
      '[US-059] [FR-179] Confirmed data only: an import waiting for review (fake extractor) leaves none of its proposals in the PDF',
      whenFake(mode, async () => {
        spendImportCreate(sub(s), 'us-059 import for review');
        const done = await runImport(
          suite,
          { target: { kind: 'pet', petId }, files: [fixture('passport-legacy-rabies.png')] },
          'us-059 import',
        );
        expect(done.view.status).toBe('ready_for_review');
        const review = await mustReview(s, done.importId);
        const proposed = proposalsOf(review)
          .map((p) => valueOf(p, 'product'))
          .find((v): v is string => typeof v === 'string' && v.length > 2);
        if (proposed === undefined) throw new Error('The import holds no proposal with a product.');
        const res = await generate({ language: 'en', sections: ALL }, 'import waiting for review');
        expectPdf(res);
        const pdf = await parsePdf(res.bytes);
        expect(pdf.text).not.toContain(proposed);
        expect(pdf.raw).not.toContain(proposed);
        expect(pdf.text).toContain(VAX); // the confirmed record is there
        expect(pdf.text).toContain(squash(en.pdf.disc6));
      }),
    );

    it('[US-059] [FR-178] Nothing selected: 400 with the issue "too_small" on "sections" (no PDF, no rate-limit use)', async () => {
      const res = await callSummary(s, petId, { language: 'en', sections: [] });
      expect(res.status).toBe(400);
      expect(res.json?.code).toBe('VALIDATION_FAILED');
      expect(issueCodes(res.json ?? {})).toContain('too_small');
      expect(JSON.stringify(res.json)).toContain('sections');
    });

    describe.skipIf(!bootstrapped)('[NFR-010] [NFR-011] other account and rate limit', () => {
      let staff: StaffSession;

      beforeAll(async () => {
        staff = await startStaff();
      }, 300_000);

      it('[US-059] [FR-177] [NFR-010] Another account asking for my pet gets 404 NOT_FOUND (never 403, never a PDF)', async () => {
        const res = await callSummary(staff.s, petId, {
          language: 'en',
          sections: ['identification', 'vaccinations', 'contacts'],
        });
        expect(res.status).toBe(404);
        expect(res.json?.code).toBe('NOT_FOUND');
        expect(res.headers.get('content-type') ?? '').not.toContain('pdf');
      });

      it('[US-059] [NFR-011] The 21st request of the hour answers 429 RATE_LIMITED with Retry-After (other account, so the main user keeps its allowance)', async () => {
        // The limiter counts per clock hour: start with at least 3 minutes left in the hour, else wait for the next one.
        const left = 3_600_000 - (Date.now() % 3_600_000);
        if (left < 180_000) await new Promise((r) => setTimeout(r, left + 5_000));
        const foreign = { language: 'en', sections: ['identification'] };
        let first429 = 0;
        let last: Awaited<ReturnType<typeof staffReq>> | undefined;
        // Bounded: the 20 allowed calls (already 1 spent by the 404 step) plus one margin; a foreign pet costs no rendering.
        for (let i = 1; i <= RATE_LIMIT + 1; i += 1) {
          // The route also has a gateway throttle (config `reports.routeThrottle`: rate 0.25 / burst 2): pace the calls at
          // 4.2 s and retry a gateway 429
          // (no `code`, GatewayError) a bounded number of times, so only the per-account 20/h limiter is measured.
          for (let attempt = 0; attempt < 4; attempt += 1) {
            await new Promise((r) => setTimeout(r, 4_200));
            last = await staffReq(staff, 'POST', SUMMARY_PATH(petId), { body: foreign });
            if (last.status !== 429 || last.body.code !== undefined) break;
            await new Promise((r) => setTimeout(r, 3_000));
          }
          if (last?.status === 429) {
            first429 = i;
            break;
          }
          expect(last?.status, `request ${i}`).toBe(404);
        }
        expect(first429, 'a 429 within 21 more requests').toBeGreaterThan(0);
        expect(first429).toBeLessThanOrEqual(RATE_LIMIT);
        expect(last?.body.code).toBe('RATE_LIMITED');
        expect(last?.headers.get('retry-after')).toMatch(/^\d+$/);
      }, 480_000);
    });
  },
);
