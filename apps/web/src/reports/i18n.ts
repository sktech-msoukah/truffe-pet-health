// `reports` catalogue of 011 [FR-178] [NFR-022]: registered on demand (idempotent), so the summary screen and the pet
// profile entry work whether the namespace is bundled eagerly or loaded lazily (plan D13).
import { useEffect, useState } from 'react';
import { getI18n } from '../i18n/index.ts';

const LANGS = ['fr', 'en'] as const;
let loading: Promise<void> | undefined;

async function register(): Promise<void> {
  const [fr, en] = await Promise.all([
    import('../../../../packages/shared/src/i18n/fr/reports.json'),
    import('../../../../packages/shared/src/i18n/en/reports.json'),
  ]);
  const i18n = getI18n();
  const bundles = { fr: fr.default, en: en.default };
  for (const lng of LANGS) i18n.addResourceBundle(lng, 'reports', bundles[lng], true, false);
}

/** Registers the reports catalogues once; a failed load can be retried. */
export function loadReportsI18n(): Promise<void> {
  loading ??= register().catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

/** True once the `reports` catalogue is available in the active instance. */
export function useReportsI18nReady(): boolean {
  const [ready, setReady] = useState(() => {
    try {
      return getI18n().hasResourceBundle(getI18n().language, 'reports');
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (ready) return;
    let cancelled = false;
    loadReportsI18n().then(
      () => {
        if (!cancelled) setReady(true);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [ready]);
  return ready;
}
