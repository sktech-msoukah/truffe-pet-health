// Static import of the fake extractor fixtures (R-08): esbuild bundles JSON imports, so the worker bundle needs no file
// access at run time. About 100 KB; harmless in prod because `getExtractor` refuses `fake` there (D6).
import indexJson from './fixtures/index.json' with { type: 'json' };
import fx_passport_legacy_identification from './fixtures/passport-legacy-identification.json' with { type: 'json' };
import fx_passport_legacy_rabies from './fixtures/passport-legacy-rabies.json' with { type: 'json' };
import fx_owner_page from './fixtures/owner-page.json' with { type: 'json' };
import fx_stamped_batch from './fixtures/stamped-batch.json' with { type: 'json' };
import fx_rabies_no_valid_until from './fixtures/rabies-no-valid-until.json' with { type: 'json' };
import fx_passport_2_identification from './fixtures/passport-2-identification.json' with { type: 'json' };
import fx_handwritten_date from './fixtures/handwritten-date.json' with { type: 'json' };
import fx_prompt_injection from './fixtures/prompt-injection.json' with { type: 'json' };
import fx_always_unavailable from './fixtures/always-unavailable.json' with { type: 'json' };
import fx_blurred_page from './fixtures/blurred-page.json' with { type: 'json' };
import fx_prescription_2p from './fixtures/prescription-2p.json' with { type: 'json' };
import fx_pages_21 from './fixtures/pages-21.json' with { type: 'json' };
import type { FixtureFile, FixtureSet } from './fake.ts';

const BY_NAME: Readonly<Record<string, unknown>> = {
  'passport-legacy-identification.json': fx_passport_legacy_identification,
  'passport-legacy-rabies.json': fx_passport_legacy_rabies,
  'owner-page.json': fx_owner_page,
  'stamped-batch.json': fx_stamped_batch,
  'rabies-no-valid-until.json': fx_rabies_no_valid_until,
  'passport-2-identification.json': fx_passport_2_identification,
  'handwritten-date.json': fx_handwritten_date,
  'prompt-injection.json': fx_prompt_injection,
  'always-unavailable.json': fx_always_unavailable,
  'blurred-page.json': fx_blurred_page,
  'prescription-2p.json': fx_prescription_2p,
  'pages-21.json': fx_pages_21,
};

/** The committed fixtures keyed like `index.json`: sha256 of the source file -> fixture. */
export function staticFixtureSet(): FixtureSet {
  const out: Record<string, FixtureFile> = {};
  for (const [sha, entry] of Object.entries(indexJson.files)) {
    const fixture = BY_NAME[entry.fixture];
    if (fixture !== undefined) out[sha] = fixture as FixtureFile;
  }
  return out;
}
