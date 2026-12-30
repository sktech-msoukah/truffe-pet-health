// Shared helpers of the rabies screens [US-051] [FR-154] (D16): explanation keys + params rendered through i18next,
// dates through `useUserFormat()`.
import type { UserFormat } from '../account/useUserFormat.ts';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** `2025-10` as "octobre 2025" / "October 2025" (user's language, UTC so the zone never shifts the month). */
function formatMonth(value: string, lang: string): string {
  const [year, month] = value.split('-').map(Number) as [number, number];
  return new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(year, month - 1, 1)))
    .replace(/ /g, '\u00a0');
}

/** Params of an explanation: `YYYY-MM-DD` values are shown in the user's date format, `YYYY-MM` values as a month name. */
export function formatParams(
  params: Record<string, string | number | boolean>,
  format: UserFormat,
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string')
      out[key] = ISO_DATE.test(value)
        ? format.formatDate(value)
        : ISO_MONTH.test(value)
          ? formatMonth(value, format.lang)
          : value;
    else if (typeof value === 'number') out[key] = value;
    else out[key] = String(value);
  }
  return out;
}

/** Explanation keys are `rules:` keys; the namespace prefix is optional in the payload. */
export function explanationKeyOf(key: string): string {
  return key.startsWith('rules:') ? key.slice('rules:'.length) : key;
}
