// The catalogue fixtures (`fixtures/catalogs/*.json`) bundled as data, so the runner stays Node-free and the back
// office run (a Lambda) needs no file access (spec 009 CL-20).
import none from '../../fixtures/catalogs/none.json';
import sameEffectiveDate from '../../fixtures/catalogs/same-effective-date.json';
import single from '../../fixtures/catalogs/single-2026.1.json';
import twoVersions from '../../fixtures/catalogs/two-versions.json';
import { CatalogFixtureSchema, type CatalogEntry, type CatalogName } from './schema.ts';

export const BUNDLED_CATALOGS: Readonly<Record<CatalogName, readonly CatalogEntry[]>> = {
  'single-2026.1': CatalogFixtureSchema.parse(single),
  'two-versions': CatalogFixtureSchema.parse(twoVersions),
  'same-effective-date': CatalogFixtureSchema.parse(sameEffectiveDate),
  none: CatalogFixtureSchema.parse(none),
};
