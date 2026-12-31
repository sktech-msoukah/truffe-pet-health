// Lazy `travel` and `rules` (travel keys) catalogues of 010 [FR-158] [NFR-022] (plan D13, CL-31): the JSON files are
// loaded in their own chunk on the first visit to a trip route, so nothing of them is in the entry bundle.
// `travel` is a new namespace; `rules-travel.json` (keys `check.<RULE>.<reason>`) is merged into the existing `rules`
// namespace (deep merge, no overwrite).
import { getI18n } from '../i18n/index.ts';

const LANGS = ['fr', 'en'] as const;
let loading: Promise<void> | undefined;

async function register(): Promise<void> {
  const [frTravel, enTravel, frRules, enRules] = await Promise.all([
    import('../../../../packages/shared/src/i18n/fr/travel.json'),
    import('../../../../packages/shared/src/i18n/en/travel.json'),
    import('../../../../packages/shared/src/i18n/fr/rules-travel.json'),
    import('../../../../packages/shared/src/i18n/en/rules-travel.json'),
  ]);
  const i18n = getI18n();
  const bundles = {
    fr: { travel: frTravel.default, rules: frRules.default },
    en: { travel: enTravel.default, rules: enRules.default },
  };
  for (const lng of LANGS) {
    i18n.addResourceBundle(lng, 'travel', bundles[lng].travel, true, false);
    i18n.addResourceBundle(lng, 'rules', bundles[lng].rules, true, false);
  }
}

/** Registers the travel catalogues once (idempotent); a failed load can be retried. */
export function loadTravelI18n(): Promise<void> {
  loading ??= register().catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}
