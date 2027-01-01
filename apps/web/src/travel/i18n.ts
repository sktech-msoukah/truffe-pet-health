// Lazy `travel` and `rules` (travel keys) catalogues of 010 [FR-158] [NFR-022] (plan D13, CL-31): the JSON files are
// loaded in their own chunk on the first visit to a trip route, so nothing of them is in the entry bundle.
// `travel` is a new namespace; `rules-travel.json` (keys `check.<RULE>.<reason>`) is merged into the existing `rules`
// namespace (deep merge, no overwrite).
import type { i18n as I18n } from 'i18next';
import { getI18n } from '../i18n/index.ts';

const LANGS = ['fr', 'en'] as const;
// One load per i18n instance (the app has one; tests create a fresh instance each).
const loading = new WeakMap<object, Promise<void>>();

async function register(i18n: I18n): Promise<void> {
  const [frTravel, enTravel, frRules, enRules] = await Promise.all([
    import('../../../../packages/shared/src/i18n/fr/travel.json'),
    import('../../../../packages/shared/src/i18n/en/travel.json'),
    import('../../../../packages/shared/src/i18n/fr/rules-travel.json'),
    import('../../../../packages/shared/src/i18n/en/rules-travel.json'),
  ]);
  // The lazy `rules` catalogue must be in the store first: it is replaced at top level when loaded.
  await i18n.loadNamespaces('rules');
  const bundles = {
    fr: { travel: frTravel.default, rules: frRules.default },
    en: { travel: enTravel.default, rules: enRules.default },
  };
  for (const lng of LANGS) {
    i18n.addResourceBundle(lng, 'travel', bundles[lng].travel, true, false);
    i18n.addResourceBundle(lng, 'rules', bundles[lng].rules, true, false);
  }
}

/** Registers the travel catalogues once per instance (idempotent); a failed load can be retried. */
export function loadTravelI18n(): Promise<void> {
  const i18n = getI18n();
  let promise = loading.get(i18n);
  if (!promise) {
    promise = register(i18n).catch((error: unknown) => {
      loading.delete(i18n);
      throw error;
    });
    loading.set(i18n, promise);
  }
  return promise;
}
