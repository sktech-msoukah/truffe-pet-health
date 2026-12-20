/**
 * Locale-aware formatting helpers shared by web, emails and PDFs (FR-035, CL-12, NFR-023).
 *
 * Built on `Intl` only. Every date/time call needs an explicit IANA time zone: the host
 * zone is never used. A new language is added by data only (one entry in `LOCALE_FORMATS`).
 */

export interface LocaleFormat {
  /** BCP 47 tag handed to `Intl` (number separators, month names). */
  readonly locale: string;
  /** Date layout: `dd`, `MMM` (short month name), `MM`, `yyyy` and any separator. */
  readonly datePattern: string;
  /** Separator between date and time in `formatDateTime`. */
  readonly dateTimeSeparator: string;
}

/** Per-language formatting data (CL-12). Times are 24 h `HH:mm` in every language. */
export const LOCALE_FORMATS: Readonly<Record<string, LocaleFormat>> = {
  fr: { locale: 'fr-FR', datePattern: 'dd/MM/yyyy', dateTimeSeparator: ' ' },
  en: { locale: 'en-US', datePattern: 'dd MMM yyyy', dateTimeSeparator: ' ' },
};

const FALLBACK_LANG = 'fr';
export const NBSP = ' ';

export interface FormatOptions {
  /** IANA time zone, for example `Europe/Paris`. Required, never the host zone. */
  timeZone: string;
}

export type DateInput = string | Date;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function formatFor(lang: string): LocaleFormat {
  return LOCALE_FORMATS[lang] ?? LOCALE_FORMATS[FALLBACK_LANG]!;
}

/** Date-only strings are calendar dates: no zone conversion. Others are instants. */
function resolve(input: DateInput, timeZone: string): { date: Date; zone: string } {
  if (typeof input === 'string' && DATE_ONLY.test(input)) {
    return { date: new Date(`${input}T00:00:00Z`), zone: 'UTC' };
  }
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) throw new RangeError(`Invalid date: ${String(input)}`);
  return { date, zone: timeZone };
}

function parts(
  date: Date,
  locale: string,
  zone: string,
  options: Intl.DateTimeFormatOptions,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat(locale, { ...options, timeZone: zone }).formatToParts(
    date,
  )) {
    out[p.type] = p.value;
  }
  return out;
}

/** `01/03/2026` (fr), `01 Mar 2026` (en). */
export function formatDate(input: DateInput, lang: string, { timeZone }: FormatOptions): string {
  const { locale, datePattern } = formatFor(lang);
  const { date, zone } = resolve(input, timeZone);
  const p = parts(date, locale, zone, { day: '2-digit', month: 'short', year: 'numeric' });
  const month2 = parts(date, 'en-US', zone, { month: '2-digit' }).month ?? '';
  return datePattern
    .replace('yyyy', p.year ?? '')
    .replace('MMM', p.month ?? '')
    .replace('MM', month2)
    .replace('dd', p.day ?? '');
}

/** `14:30`, 24 h in every language. */
export function formatTime(input: DateInput, lang: string, { timeZone }: FormatOptions): string {
  const { locale } = formatFor(lang);
  const { date, zone } = resolve(input, timeZone);
  const p = parts(date, locale, zone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

/** Date and time in the same zone, for example `01/03/2026 14:30`. */
export function formatDateTime(input: DateInput, lang: string, options: FormatOptions): string {
  return `${formatDate(input, lang, options)}${formatFor(lang).dateTimeSeparator}${formatTime(input, lang, options)}`;
}

/** Number with the locale decimal separator (`23,4` / `23.4`). */
export function formatNumber(
  value: number,
  lang: string,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(formatFor(lang).locale, options).format(value);
}

/** `23,4 kg` (fr) / `23.4 kg` (en), with a non-breaking space. */
export function formatWeightKg(value: number, lang: string): string {
  return `${formatNumber(value, lang, { maximumFractionDigits: 2 })}${NBSP}kg`;
}
