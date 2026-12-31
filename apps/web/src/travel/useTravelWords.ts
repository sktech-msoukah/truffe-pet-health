// Overall-result words for the eager pages (dashboard, calendar, notification centre) [FR-163] [NFR-022]: the words
// live in the lazy `travel` catalogue (its own chunk), so a page that shows a trip loads it on demand and keeps a
// neutral placeholder until it is there. Nothing travel-specific enters the entry bundle.
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { loadTravelI18n } from './i18n.ts';

export interface TravelWords {
  /** False until the catalogue is registered (labels are then empty strings). */
  ready: boolean;
  overall: (status: string) => string;
  /** Name of a checklist item kind (`species`, `rabies_entry`...), or '' when unknown. */
  itemKind: (kind: string | undefined) => string;
}

/** Loads the `travel` catalogue when `enabled` and returns label helpers. */
export function useTravelWords(enabled = true): TravelWords {
  const { t, i18n } = useTranslation('travel');
  const [ready, setReady] = useState(() => i18n.hasResourceBundle(i18n.language, 'travel'));
  useEffect(() => {
    if (!enabled || ready) return;
    let cancelled = false;
    loadTravelI18n().then(
      () => {
        if (!cancelled) setReady(true);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, ready]);
  const overall = useCallback(
    (status: string): string => (ready ? t(`overall.${status}`, { defaultValue: '' }) : ''),
    [ready, t],
  );
  const itemKind = useCallback(
    (kind: string | undefined): string =>
      ready && kind ? t(`item.kind.${kind}`, { defaultValue: '' }) : '',
    [ready, t],
  );
  return { ready, overall, itemKind };
}
