// Localised weekday and month names of the calendar. The date itself is formatted by `useUserFormat`;
// `Intl` is only used for names it does not expose, on a UTC calendar date (no zone shift).
const localeOf = (lang: string): string => (lang.startsWith('en') ? 'en-US' : 'fr-FR');

export function weekdayName(date: string, lang: string, width: 'short' | 'long'): string {
  return new Intl.DateTimeFormat(localeOf(lang), { weekday: width, timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );
}

export function monthTitle(date: string, lang: string): string {
  return new Intl.DateTimeFormat(localeOf(lang), {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
}
