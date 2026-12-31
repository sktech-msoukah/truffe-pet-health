// Small formatting helpers of the trip list and detail pages [FR-164] [NFR-022].
import type { TravelPlanSummary } from '@truffe-pet-health/shared/api/travel';
import type { Translate } from './DeadlineText.tsx';

/** Localised country or territory name, the code itself when unknown. */
export function regionName(code: string, lang: string): string {
  try {
    return new Intl.DisplayNames([lang], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** "30 days, 7 days" in the user's language (lead times of the default trip reminder). */
export function leadsText(leads: readonly number[], lang: string): string {
  const unit = new Intl.NumberFormat(lang, { style: 'unit', unit: 'day', unitDisplay: 'long' });
  return new Intl.ListFormat(lang, { style: 'narrow', type: 'unit' }).format(
    leads.map((n) => unit.format(n)),
  );
}

/** "Entry on {date}" or "{date} to {date}". */
export function datesText(
  plan: Pick<TravelPlanSummary, 'entryDate' | 'returnDate'>,
  t: Translate,
  formatDate: (iso: string) => string,
): string {
  return plan.returnDate
    ? t('list.dates', {
        entryDate: formatDate(plan.entryDate),
        returnDate: formatDate(plan.returnDate),
      })
    : t('list.entryOnly', { entryDate: formatDate(plan.entryDate) });
}
