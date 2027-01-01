// Health summary view model (011, T012) [US-059] [FR-177] [FR-178] [FR-179] [NFR-022] [CL-03 to CL-07].
// Pure function: the confirmed data of one pet (loaded by `data.ts`) plus the request give the sections to print, in
// the FR-177 order, in the PDF language. No I/O, no legal or travel interpretation (DISC-6 is printed as is).
import { DateTime } from 'luxon';
import { sanitiseFeedbackText } from '@truffe-pet-health/shared/feedback/limits';
import {
  formatDate,
  formatTime,
  resources,
  type SupportedLang,
} from '@truffe-pet-health/shared/i18n';
import {
  DEFAULT_VISITS_PERIOD_MONTHS,
  SUMMARY_SECTIONS,
  type SummaryRequest,
  type SummarySection,
} from '@truffe-pet-health/shared/api/reports';
import { SUMMARY_LIMITS } from '@truffe-pet-health/shared/reports/limits';
import { courseLastDay, type CourseEnd } from '@truffe-pet-health/shared/time/doses';

export interface SummaryRecordInput {
  recordId: string;
  category: 'vaccination' | 'antiparasitic' | 'medication' | 'visit' | 'condition';
  date?: string | undefined;
  time?: string | undefined;
  // vaccination
  valences?: readonly string[] | undefined;
  otherLabel?: string | undefined;
  product?: string | undefined;
  batch?: string | undefined;
  validUntil?: string | undefined;
  // antiparasitic
  type?: string | undefined;
  administeredBy?: string | undefined;
  // visit
  status?: string | undefined;
  visitType?: string | undefined;
  reason?: string | undefined;
  clinic?: string | undefined;
  vetName?: string | undefined;
  // medication
  medication?: string | undefined;
  dosageText?: string | undefined;
  start?: string | undefined;
  end?: CourseEnd | undefined;
  lastDay?: string | undefined;
  stoppedOn?: string | undefined;
  // condition
  name?: string | undefined;
  conditionType?: string | undefined;
  since?: string | undefined;
  origin:
    | { type: 'manual' }
    | {
        type: 'ai-import';
        importId?: string | undefined;
        confirmedBy?: string | undefined;
        confirmedAt?: string | undefined;
      };
}

export interface SummaryContactInput {
  contactId: string;
  clinicName?: string | undefined;
  vetName?: string | undefined;
  phone?: string | undefined;
  email?: string | undefined;
  address?: string | undefined;
  emergency?: boolean | undefined;
}

export interface SummaryData {
  /** Owner's IANA zone. */
  zone: string;
  pet: {
    petId: string;
    name: string;
    species: string;
    breed?: string | undefined;
    sex?: string | undefined;
    neutered?: boolean | undefined;
    birthDate?: { date: string } | { month: string; approximate: true } | undefined;
    colour?: string | undefined;
    status: 'active' | 'deceased' | 'rehomed';
    statusChangedAt?: string | undefined;
  };
  identification?: { type: string; number: string; date?: string | undefined } | undefined;
  passport?:
    { number: string; issueDate?: string | undefined; model?: string | undefined } | undefined;
  records: SummaryRecordInput[];
  contacts: SummaryContactInput[];
  primaryVetContactId?: string | undefined;
}

export interface SummarySectionModel {
  id: SummarySection;
  title: string;
  fields?: { label: string; value: string }[];
  columns?: string[];
  rows?: string[][];
  emptyText?: string;
  moreNotShown?: string;
  disclaimer?: string;
}

export interface SummaryModel {
  language: SupportedLang;
  title: string;
  generatedLine: string;
  includedLine: string;
  disc6: string;
  header: {
    petName: string;
    owner?: { label: string; name: string; phone: string };
    statusNote?: string;
  };
  sections: SummarySectionModel[];
  /** Ids of `ai-import` records without `confirmedBy`, left out of the document (CL-05). */
  skippedRecordIds: string[];
}

const fill = (template: string, vars: Record<string, string | number>): string =>
  template.replace(/\{(\w+)(?:,[^}]*)?\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));

/** Free text: sanitised, then cut to the limit (ellipsis included). */
function text(value: string | undefined): string {
  if (value === undefined) return '';
  const clean = sanitiseFeedbackText(value);
  const chars = Array.from(clean);
  return chars.length <= SUMMARY_LIMITS.maxTextChars
    ? clean
    : `${chars.slice(0, SUMMARY_LIMITS.maxTextChars - 1).join('')}…`;
}

const byDateDesc = (a: SummaryRecordInput, b: SummaryRecordInput): number =>
  (b.date ?? '').localeCompare(a.date ?? '') || (b.time ?? '').localeCompare(a.time ?? '');

export function buildSummaryModel(
  data: SummaryData,
  request: SummaryRequest,
  { now }: { now: Date },
): SummaryModel {
  const lang = request.language;
  const t = resources[lang];
  const pdf = t.reports.pdf;
  const zone = data.zone;
  const today = DateTime.fromJSDate(now, { zone }).toISODate() ?? '';
  const fmt = (d: string): string => formatDate(d, lang, { timeZone: zone });
  const label = (dict: unknown, key: string | undefined): string =>
    key === undefined ? '' : ((dict as Record<string, string>)[key] ?? text(key));

  // CL-05: never print an import proposal, whatever happens upstream.
  const skippedRecordIds: string[] = [];
  const records = data.records.filter((r) => {
    if (r.origin.type === 'ai-import' && !r.origin.confirmedBy) {
      skippedRecordIds.push(r.recordId);
      return false;
    }
    return true;
  });
  const of = (category: SummaryRecordInput['category']): SummaryRecordInput[] =>
    records.filter((r) => r.category === category);

  const period = request.visitsPeriodMonths ?? DEFAULT_VISITS_PERIOD_MONTHS;
  const cutoff = (months: number): string =>
    DateTime.fromISO(today, { zone: 'utc' }).minus({ months }).toISODate() ?? '';

  const table = (
    id: SummarySection,
    columns: string[],
    list: { cells: string[] }[],
    disclaimer?: string,
  ): SummarySectionModel => {
    const title = t.reports.sections[id];
    if (list.length === 0) return { id, title, emptyText: pdf.noRecords };
    const shown = list.slice(0, SUMMARY_LIMITS.maxRowsPerSection);
    const hidden = list.length - shown.length;
    return {
      id,
      title,
      columns,
      rows: shown.map((r) => r.cells),
      ...(hidden > 0 ? { moreNotShown: fill(pdf.moreNotShown, { n: hidden }) } : {}),
      ...(disclaimer === undefined ? {} : { disclaimer }),
    };
  };
  const f = pdf.fields;
  const statusNote = (plain: string, dated: string, at: string | undefined): string =>
    at === undefined ? plain : fill(dated, { date: fmt(at) });

  const builders: Record<SummarySection, () => SummarySectionModel> = {
    identification: () => {
      const p = data.pet;
      const fields: { label: string; value: string }[] = [
        { label: f.name, value: text(p.name) },
        { label: f.species, value: label(t.pets.species, p.species) },
      ];
      const add = (l: string, v: string | undefined): void => {
        if (v !== undefined && v !== '') fields.push({ label: l, value: v });
      };
      add(f.breed, p.breed === undefined ? undefined : text(p.breed));
      add(f.sex, p.sex === undefined ? undefined : label(t.pets.sex, p.sex));
      add(f.neutered, p.neutered === undefined ? undefined : p.neutered ? pdf.yes : pdf.no);
      if (p.birthDate !== undefined) {
        add(
          f.birthDate,
          'date' in p.birthDate
            ? fmt(p.birthDate.date)
            : fill(pdf.aboutYear, { year: p.birthDate.month.slice(0, 4) }),
        );
      }
      add(f.colour, p.colour === undefined ? undefined : text(p.colour));
      const id = data.identification;
      if (id !== undefined) {
        add(f.identificationType, text(id.type));
        add(f.identificationNumber, text(id.number));
        add(f.identificationDate, id.date === undefined ? undefined : fmt(id.date));
      }
      const pp = data.passport;
      if (pp !== undefined) {
        add(f.passportNumber, text(pp.number));
        add(
          f.passportModel,
          pp.model === undefined ? undefined : label(t.pets.passport.models, pp.model),
        );
        add(f.passportIssueDate, pp.issueDate === undefined ? undefined : fmt(pp.issueDate));
      }
      return { id: 'identification', title: t.reports.sections.identification, fields };
    },

    conditions: () =>
      table(
        'conditions',
        [f.condition, f.type, f.since],
        of('condition')
          .filter((r) => r.status === 'active')
          .sort((a, b) => text(a.name).localeCompare(text(b.name)))
          .map((r) => ({
            cells: [
              text(r.name),
              label(t.records.conditionType, r.conditionType),
              r.since === undefined ? '' : r.since.length === 10 ? fmt(r.since) : r.since,
            ],
          })),
      ),

    courses: () =>
      table(
        'courses',
        [f.product, f.dosage, f.startDate, f.endDate],
        of('medication')
          .filter((r) => {
            if (r.stoppedOn !== undefined || r.start === undefined || r.start > today) return false;
            const last = r.lastDay ?? (r.end === undefined ? null : courseLastDay(r.start, r.end));
            return last === null || last >= today;
          })
          .sort((a, b) => (b.start ?? '').localeCompare(a.start ?? ''))
          .map((r) => {
            const last = r.lastDay ?? (r.end === undefined ? null : courseLastDay(r.start!, r.end));
            return {
              cells: [
                text(r.medication),
                text(r.dosageText),
                fmt(r.start!),
                last === null ? '' : fmt(last),
              ],
            };
          }),
        pdf.disc5,
      ),

    vaccinations: () =>
      table(
        'vaccinations',
        [f.date, f.product, f.valences, f.batch, f.validity],
        of('vaccination')
          .filter((r) => r.date !== undefined)
          .sort(byDateDesc)
          .map((r) => ({
            cells: [
              fmt(r.date!),
              text(r.product),
              (r.valences ?? [])
                .map((v) =>
                  v === 'other' && r.otherLabel ? text(r.otherLabel) : label(t.records.valence, v),
                )
                .join(', '),
              text(r.batch),
              r.validUntil === undefined
                ? ''
                : fill(r.validUntil < today ? pdf.expiredOn : pdf.validUntil, {
                    date: fmt(r.validUntil),
                  }),
            ],
          })),
      ),

    antiparasitics: () => {
      const from = cutoff(12);
      return table(
        'antiparasitics',
        [f.date, f.product, f.type, f.administeredBy],
        of('antiparasitic')
          .filter((r) => r.date !== undefined && r.date >= from && r.date <= today)
          .sort(byDateDesc)
          .map((r) => ({
            cells: [
              fmt(r.date!),
              text(r.product),
              label(t.records.antiparasitic.type, r.type),
              label(t.records.antiparasitic.administeredBy, r.administeredBy),
            ],
          })),
      );
    },

    visits: () => {
      const from = period === 'all' ? undefined : cutoff(period);
      return table(
        'visits',
        [f.date, f.type, f.reason, f.clinic, f.vet],
        of('visit')
          .filter(
            (r) =>
              r.status === 'completed' &&
              r.date !== undefined &&
              r.date <= today &&
              (from === undefined || r.date >= from),
          )
          .sort(byDateDesc)
          .map((r) => ({
            cells: [
              fmt(r.date!),
              label(t.records.visitType, r.visitType),
              text(r.reason),
              text(r.clinic),
              text(r.vetName),
            ],
          })),
      );
    },

    contacts: () => {
      const primary = data.contacts.find((c) => c.contactId === data.primaryVetContactId);
      const emergency = data.contacts.filter((c) => c.emergency === true && c !== primary);
      const row = (role: string, c: SummaryContactInput): { cells: string[] } => ({
        cells: [
          role,
          text(c.clinicName),
          text(c.vetName),
          text(c.phone),
          text(c.email),
          text(c.address),
        ],
      });
      return table(
        'contacts',
        [f.role, f.clinic, f.vet, f.phone, f.email, f.address],
        [
          ...(primary === undefined ? [] : [row(pdf.contactRoles.primaryVet, primary)]),
          ...emergency.map((c) => row(pdf.contactRoles.emergency, c)),
        ],
      );
    },
  };

  const chosen = SUMMARY_SECTIONS.filter((s) => request.sections.includes(s));
  const sections = chosen.map((s) => builders[s]());

  const petName = text(data.pet.name);
  return {
    language: lang,
    title: fill(pdf.title, { petName }),
    generatedLine: fill(pdf.generatedOn, {
      date: formatDate(now, lang, { timeZone: zone }),
      time: formatTime(now, lang, { timeZone: zone }),
      zone,
    }),
    includedLine: fill(pdf.includedSections, {
      sections: chosen.map((s) => t.reports.sections[s]).join(', '),
    }),
    disc6: pdf.disc6,
    header: {
      petName,
      ...(request.owner === undefined
        ? {}
        : {
            owner: {
              label: pdf.owner,
              name: text(request.owner.name),
              phone: text(request.owner.phone),
            },
          }),
      ...(data.pet.status === 'deceased' || data.pet.status === 'rehomed'
        ? {
            statusNote: statusNote(
              data.pet.status === 'deceased' ? pdf.deceased : pdf.archived,
              data.pet.status === 'deceased' ? pdf.deceasedOn : pdf.archivedOn,
              data.pet.statusChangedAt,
            ),
          }
        : {}),
    },
    sections,
    skippedRecordIds,
  };
}
