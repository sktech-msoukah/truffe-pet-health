// Dates shown in transactional emails (FR-019, CL-07): the user's language and profile time zone, never UTC.
import { formatDateTime } from '@truffe-pet-health/shared/i18n';

const DEFAULT_ZONE = 'Europe/Paris';

const validZone = (value: unknown): string => {
  if (typeof value !== 'string' || value === '') return DEFAULT_ZONE;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return value;
  } catch {
    return DEFAULT_ZONE;
  }
};

/** `dd/MM/yyyy HH:mm` (fr) or `dd MMM yyyy HH:mm` (en) in the profile zone (fallback Europe/Paris). */
export const emailDateTime = (at: Date, lang: string, timeZone: unknown): string =>
  formatDateTime(at, lang, { timeZone: validZone(timeZone) });
