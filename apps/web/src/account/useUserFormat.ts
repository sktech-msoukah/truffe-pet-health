// Date, time and number formatting bound to the account zone and language [FR-019] [D16].
// Signed-in users: session `timeZone` + account language. Visitors: device zone + UI language.
import {
  formatDate,
  formatDateTime,
  formatNumber,
  formatTime,
  type DateInput,
} from '@truffe-pet-health/shared/i18n/format';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../api/queries.ts';

export interface UserFormat {
  lang: string;
  timeZone: string;
  formatDate: (input: DateInput) => string;
  formatTime: (input: DateInput) => string;
  formatDateTime: (input: DateInput) => string;
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
}

function deviceTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** Pure binding, usable outside React. */
export function bindUserFormat(lang: string, timeZone: string): UserFormat {
  const options = { timeZone };
  return {
    lang,
    timeZone,
    formatDate: (input) => formatDate(input, lang, options),
    formatTime: (input) => formatTime(input, lang, options),
    formatDateTime: (input) => formatDateTime(input, lang, options),
    formatNumber: (value, opts) => formatNumber(value, lang, opts),
  };
}

export function useUserFormat(): UserFormat {
  const { i18n } = useTranslation();
  const account = useSession(false).data;
  const lang = account?.language ?? i18n.resolvedLanguage ?? i18n.language;
  const timeZone = account?.timeZone ?? deviceTimeZone();
  return useMemo(() => bindUserFormat(lang, timeZone), [lang, timeZone]);
}
