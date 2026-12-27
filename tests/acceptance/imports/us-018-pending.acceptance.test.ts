import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  api,
  discardImport,
  fixedPet,
  fixture,
  getImport,
  pollUntil,
  runImport,
  startImports,
  token,
  whenFake,
  type ImportsSuite,
} from './helpers.ts';

/**
 * [US-018] [FR-047] Re-run (005, pending-import half only, T036): an import ready for review appears on the dashboard with
 * its status, file count, pet and deletion date ("Review now" is the label the web app draws from this entry). The trip
 * half (FR-046, "Action needed") is built in 010 and is not asserted here. Fake extractor only.
 */
const enabled = isAcceptanceEnabled();
if (!enabled)
  console.warn('[T036] US-018 pending-import acceptance skipped: set RUN_ACCEPTANCE=1.');

interface PendingEntry {
  importId: string;
  status: string;
  fileCount: number;
  petId?: string;
  petName?: string;
  deletesOn: string;
}
interface DashBody {
  pendingImports?: PendingEntry[];
  pendingImportsTotal?: number;
}

describe.skipIf(!enabled)(
  'US-018 pending imports on the dashboard (dev, fake extractor)',
  { timeout: 600_000 },
  () => {
    let suite: ImportsSuite;
    const mode = () => suite?.mode;

    beforeAll(async () => {
      suite = await startImports('r7g');
    });
    afterAll(async () => {
      await suite?.imports.cleanup();
    });

    const dash = () => api<DashBody>(suite.s.rt, 'GET', '/v1/dashboard', { token: token(suite.s) });

    it(
      '[US-018] [FR-047] Trips and pending imports: an import ready for review shows on the dashboard with its deletion date, and leaves it when discarded',
      whenFake(mode, async () => {
        const { s } = suite;
        const rexId = await fixedPet(s, 'Rex');
        const done = await runImport(
          suite,
          { target: { kind: 'pet', petId: rexId }, files: [fixture('passport-legacy-rabies.png')] },
          'dashboard card',
        );
        expect(done.view.status).toBe('ready_for_review');
        const entry = await pollUntil(
          'pending import on the dashboard',
          async () => {
            const res = await dash();
            expect(res.status).toBe(200);
            return res.body.pendingImports?.find((i) => i.importId === done.importId);
          },
          30_000,
          2_000,
        );
        expect(entry).toMatchObject({
          status: 'ready_for_review',
          fileCount: 1,
          petId: rexId,
          petName: 'Rex',
        });
        expect(entry.deletesOn).toBe(done.view.deletesOn);
        expect((await dash()).body.pendingImportsTotal).toBeGreaterThanOrEqual(1);

        const view = await getImport(s, done.importId);
        expect((await discardImport(s, done.importId, view.body.version)).status).toBe(204);
        await pollUntil(
          'discarded import leaves the dashboard',
          async () =>
            (await dash()).body.pendingImports?.some((i) => i.importId === done.importId) === true
              ? undefined
              : true,
          30_000,
          2_000,
        );
      }),
    );
  },
);
