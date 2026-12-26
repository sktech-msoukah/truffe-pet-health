// Written-date reading of 007 (CL-13): day-month-year, month names in FR, EN, DE, ES, IT, NL, PT, 2-digit year pivot,
// ambiguity rule. Pure. Output `YYYY-MM-DD` [FR-135] [FR-131].
import type { Confidence } from './extraction.ts';

export type MonthTableLang = 'fr' | 'en' | 'de' | 'es' | 'it' | 'nl' | 'pt';

/** Month names and common abbreviations, lower case, without diacritics, no trailing dot. */
export const MONTH_TABLES: Readonly<Record<MonthTableLang, Readonly<Record<string, number>>>> = {
  fr: {
    janvier: 1,
    janv: 1,
    jan: 1,
    fevrier: 2,
    fevr: 2,
    fev: 2,
    mars: 3,
    mar: 3,
    avril: 4,
    avr: 4,
    mai: 5,
    juin: 6,
    juillet: 7,
    juil: 7,
    aout: 8,
    septembre: 9,
    sept: 9,
    sep: 9,
    octobre: 10,
    oct: 10,
    novembre: 11,
    nov: 11,
    decembre: 12,
    dec: 12,
  },
  en: {
    january: 1,
    jan: 1,
    february: 2,
    feb: 2,
    march: 3,
    mar: 3,
    april: 4,
    apr: 4,
    may: 5,
    june: 6,
    jun: 6,
    july: 7,
    jul: 7,
    august: 8,
    aug: 8,
    september: 9,
    sept: 9,
    sep: 9,
    october: 10,
    oct: 10,
    november: 11,
    nov: 11,
    december: 12,
    dec: 12,
  },
  de: {
    januar: 1,
    janner: 1,
    jan: 1,
    februar: 2,
    feb: 2,
    marz: 3,
    maerz: 3,
    mar: 3,
    april: 4,
    apr: 4,
    mai: 5,
    juni: 6,
    jun: 6,
    juli: 7,
    jul: 7,
    august: 8,
    aug: 8,
    september: 9,
    sept: 9,
    sep: 9,
    oktober: 10,
    okt: 10,
    november: 11,
    nov: 11,
    dezember: 12,
    dez: 12,
  },
  es: {
    enero: 1,
    ene: 1,
    febrero: 2,
    feb: 2,
    marzo: 3,
    mar: 3,
    abril: 4,
    abr: 4,
    mayo: 5,
    may: 5,
    junio: 6,
    jun: 6,
    julio: 7,
    jul: 7,
    agosto: 8,
    ago: 8,
    septiembre: 9,
    setiembre: 9,
    sept: 9,
    sep: 9,
    set: 9,
    octubre: 10,
    oct: 10,
    noviembre: 11,
    nov: 11,
    diciembre: 12,
    dic: 12,
  },
  it: {
    gennaio: 1,
    gen: 1,
    febbraio: 2,
    feb: 2,
    marzo: 3,
    mar: 3,
    aprile: 4,
    apr: 4,
    maggio: 5,
    mag: 5,
    giugno: 6,
    giu: 6,
    luglio: 7,
    lug: 7,
    agosto: 8,
    ago: 8,
    settembre: 9,
    sett: 9,
    set: 9,
    ottobre: 10,
    ott: 10,
    novembre: 11,
    nov: 11,
    dicembre: 12,
    dic: 12,
  },
  nl: {
    januari: 1,
    jan: 1,
    februari: 2,
    feb: 2,
    maart: 3,
    mrt: 3,
    april: 4,
    apr: 4,
    mei: 5,
    juni: 6,
    jun: 6,
    juli: 7,
    jul: 7,
    augustus: 8,
    aug: 8,
    september: 9,
    sept: 9,
    sep: 9,
    oktober: 10,
    okt: 10,
    november: 11,
    nov: 11,
    december: 12,
    dec: 12,
  },
  pt: {
    janeiro: 1,
    jan: 1,
    fevereiro: 2,
    fev: 2,
    marco: 3,
    mar: 3,
    abril: 4,
    abr: 4,
    maio: 5,
    mai: 5,
    junho: 6,
    jun: 6,
    julho: 7,
    jul: 7,
    agosto: 8,
    ago: 8,
    setembro: 9,
    set: 9,
    outubro: 10,
    out: 10,
    novembro: 11,
    dezembro: 12,
    dez: 12,
  },
};

const MONTHS: ReadonlyMap<string, number> = new Map(
  Object.values(MONTH_TABLES).flatMap((t) => Object.entries(t)),
);

export type DateRuleReason = 'two_digit_year' | 'ambiguous_day_month';

export interface ParsedDate {
  /** `YYYY-MM-DD`, or undefined when the text is not a readable date (the field becomes `not_readable`). */
  readonly date: string | undefined;
  /** True when a CL-13 rule lowers the confidence to `low`. */
  readonly lowConfidence: boolean;
  readonly reasons: readonly DateRuleReason[];
}

export interface DateContext {
  /** Current instant (injected clock). */
  readonly now: Date;
  /** The page is an EU passport model: printed DD/MM/YYYY boxes, so day-month order is not ambiguous. */
  readonly euPassport?: boolean;
}

const UNREADABLE: ParsedDate = { date: undefined, lowConfidence: false, reasons: [] };

function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\u00df/g, 'ss')
    .trim();
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

function build(
  day: number,
  month: number,
  year: number,
  extra: readonly DateRuleReason[],
): ParsedDate {
  if (month < 1 || month > 12 || day < 1 || year < 1900 || year > 2100) return UNREADABLE;
  if (day > daysInMonth(year, month)) return UNREADABLE;
  return {
    date: `${pad(year, 4)}-${pad(month)}-${pad(day)}`,
    lowConfidence: extra.length > 0,
    reasons: extra,
  };
}

/** Pivot of a 2-digit year: `20YY` when it is at most the current year + 1, else `19YY` (CL-13). */
export function expandTwoDigitYear(yy: number, now: Date): number {
  const current = now.getUTCFullYear();
  return 2000 + yy <= current + 1 ? 2000 + yy : 1900 + yy;
}

function readYear(raw: string, now: Date): { year: number; twoDigit: boolean } | undefined {
  if (!/^\d+$/.test(raw)) return undefined;
  if (raw.length === 4) return { year: Number(raw), twoDigit: false };
  if (raw.length === 2) return { year: expandTwoDigitYear(Number(raw), now), twoDigit: true };
  return undefined;
}

const NUMERIC = /^(\d{1,2})\s*([/.-])\s*(\d{1,2})\s*\2\s*(\d{2}|\d{4})$/;
const ISO_LIKE = /^(\d{4})\s*([/.-])\s*(\d{1,2})\s*\2\s*(\d{1,2})$/;
// "3 mars 2026", "3rd of March 2026", "03-Mar-26", "1er janvier 2026", "3. März 2026"
const DAY_MONTH_NAME =
  /^(\d{1,2})(?:er|st|nd|rd|th|\.)?[\s.-]*(?:de |of |del |di |van )?[\s.-]*([a-z]+)\.?[\s.,-]*(?:de |del |of )?[\s.,-]*(\d{2}|\d{4})$/;
// "March 3, 2026"
const MONTH_NAME_DAY = /^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/;

/**
 * Reads a written date as day-month-year. Impossible dates (31/02) and unknown formats give `date: undefined`.
 * Low confidence: a 2-digit year, or a numeric date whose day and month are both <= 12 and differ on a page that is
 * not an EU passport.
 */
export function parseWrittenDate(text: string, ctx: DateContext): ParsedDate {
  const t = fold(text).replace(/\s+/g, ' ');
  if (t.length === 0 || t.length > 40) return UNREADABLE;

  const iso = ISO_LIKE.exec(t);
  if (iso !== null) return build(Number(iso[4]), Number(iso[3]), Number(iso[1]), []);

  const num = NUMERIC.exec(t);
  if (num !== null) {
    const day = Number(num[1]);
    const month = Number(num[3]);
    const y = readYear(num[4]!, ctx.now);
    if (y === undefined) return UNREADABLE;
    const reasons: DateRuleReason[] = [];
    if (y.twoDigit) reasons.push('two_digit_year');
    if (day <= 12 && month <= 12 && day !== month && ctx.euPassport !== true) {
      reasons.push('ambiguous_day_month');
    }
    return build(day, month, y.year, reasons);
  }

  const dmn = DAY_MONTH_NAME.exec(t);
  if (dmn !== null) {
    const month = MONTHS.get(dmn[2]!);
    const y = readYear(dmn[3]!, ctx.now);
    if (month === undefined || y === undefined) return UNREADABLE;
    return build(Number(dmn[1]), month, y.year, y.twoDigit ? ['two_digit_year'] : []);
  }

  const mnd = MONTH_NAME_DAY.exec(t);
  if (mnd !== null) {
    const month = MONTHS.get(mnd[1]!);
    const y = readYear(mnd[3]!, ctx.now);
    if (month === undefined || y === undefined) return UNREADABLE;
    return build(Number(mnd[2]), month, y.year, []);
  }
  return UNREADABLE;
}

/** Reads a written time ("9h30", "09:30", "9.30", "14h", "9:30 pm") as `HH:MM`; undefined when not a time. */
export function parseWrittenTime(text: string): string | undefined {
  const t = fold(text).replace(/\s+/g, '');
  const m = /^(\d{1,2})(?:[:h.](\d{2})?)?(am|pm)?$/.exec(t);
  if (m === null || (m[2] === undefined && !/[:h.]/.test(t) && m[3] === undefined))
    return undefined;
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  if (m[3] !== undefined) {
    if (h < 1 || h > 12) return undefined;
    h = (h % 12) + (m[3] === 'pm' ? 12 : 0);
  }
  if (h > 23 || min > 59) return undefined;
  return `${pad(h)}:${pad(min)}`;
}

const RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };

/** The lower of the model's confidence and the rule's (CL-13): a lowering rule yields `low`. */
export function combineConfidence(
  model: Confidence | undefined,
  ruleLow: boolean,
): Confidence | undefined {
  if (ruleLow) return 'low';
  return model;
}

/** The lower of two confidences; an absent one does not lower. */
export function lowerConfidence(
  a: Confidence | undefined,
  b: Confidence | undefined,
): Confidence | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return RANK[a] <= RANK[b] ? a : b;
}
