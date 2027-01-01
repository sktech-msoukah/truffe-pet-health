// Plain-string titles and subtitles of stored records (R-4, FU9-07, CL-25). Leaf module: it depends only on the shared
// title references and the `records` catalogues (not on the whole i18n bundle, the rules engine or the record views),
// so `documents` can render record titles without bundling them.
import type { SupportedLang } from '@truffe-pet-health/shared/i18n';
import type { HealthRecordCategory } from '@truffe-pet-health/shared/model/keys';
import enRecords from '@truffe-pet-health/shared/i18n/en/records.json';
import frRecords from '@truffe-pet-health/shared/i18n/fr/records.json';
import {
  recordSubtitle,
  recordTitle,
  type TextRef,
  type TitledRecord,
} from '@truffe-pet-health/shared/records/titles';
import type { PlainItem } from '../platform/ddb-errors.ts';

/** The `records` catalogue per language, addressed by the dotted paths `records.*` used below. */
const resources: Readonly<Record<SupportedLang, { records: unknown }>> = {
  fr: { records: frRecords },
  en: { records: enRecords },
};

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

// ---------------------------------------------------------------------------
// Title and subtitle (R-4): plain strings in the account language
// ---------------------------------------------------------------------------

/** Value of a dotted catalogue path (`records.valence.rabies`) in a language, or undefined. */
function catalogue(lang: SupportedLang, path: string): string | undefined {
  let node: unknown = resources[lang];
  for (const part of path.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : undefined;
}

/** Replaces `{name}` placeholders (user texts are inserted as they are, never interpreted). */
const fill = (template: string, params: Readonly<Record<string, string>>): string =>
  template.replace(/\{(\w+)\}/g, (whole, name: string) => params[name] ?? whole);

const label = (lang: SupportedLang, path: string, code: string | undefined): string =>
  code === undefined ? '' : (catalogue(lang, `${path}.${code}`) ?? code);

const valenceLabels = (lang: SupportedLang, csv: string | undefined): string =>
  (csv ?? '')
    .split(',')
    .filter((v) => v !== '')
    .map((v) => label(lang, 'records.valence', v))
    .join(', ');

/**
 * Renders a `TextRef` of `records/titles.ts` in `lang`. The shared catalogues hold the labels (categories, valences,
 * types, visit and condition types); the user texts travel as params and are never translated. Valence codes are
 * language neutral and mapped to labels here.
 */
export function renderTextRef(ref: TextRef, lang: SupportedLang): string {
  const p = ref.params ?? {};
  switch (ref.key) {
    case 'records.title.vaccination.product':
      return p.product ?? '';
    case 'records.title.vaccination.valences':
    case 'records.subtitle.valences':
      return valenceLabels(lang, p.valences);
    case 'records.title.antiparasitic.product': {
      const template = catalogue(lang, 'records.antiparasitic.titleLine') ?? '{type}: {product}';
      return fill(template, {
        type: label(lang, 'records.antiparasitic.type', p.type),
        product: p.product ?? '',
      });
    }
    case 'records.title.antiparasitic.type':
    case 'records.subtitle.type':
      return label(lang, 'records.antiparasitic.type', p.type);
    case 'records.title.medication':
      return p.medication ?? '';
    case 'records.title.visit.reason':
      return `${label(lang, 'records.visitType', p.visitType)}: ${p.reason ?? ''}`;
    case 'records.title.visit.type':
      return label(lang, 'records.visitType', p.visitType);
    case 'records.title.condition':
      return p.name ?? '';
    case 'records.subtitle.conditionType':
      return label(lang, 'records.conditionType', p.conditionType);
    case 'records.subtitle.vetClinic':
      return `${p.vetName ?? ''} · ${p.clinic ?? ''}`;
    case 'records.subtitle.vet':
      return p.vetName ?? '';
    case 'records.subtitle.clinic':
      return p.clinic ?? '';
    default:
      return ref.key;
  }
}

/** The fields of a stored record that `recordTitle` / `recordSubtitle` read. */
export function titledOf(item: PlainItem): TitledRecord {
  return {
    category: item.category as HealthRecordCategory,
    valences: Array.isArray(item.valences) ? (item.valences as string[]) : undefined,
    otherLabel: str(item.otherLabel),
    product: str(item.product),
    medication: str(item.medication),
    antiparasiticType: str(item.type),
    visitType: str(item.visitType),
    reason: str(item.reason),
    name: str(item.name),
    conditionType: str(item.conditionType),
    vetName: str(item.vetName),
    clinic: str(item.clinic),
  };
}

/** Stored attributes that `titledOf` reads (the timeline projects them, T016). */
export const TITLED_ATTRIBUTES = [
  'category',
  'valences',
  'otherLabel',
  'product',
  'medication',
  'type',
  'visitType',
  'reason',
  'name',
  'conditionType',
  'vetName',
  'clinic',
] as const;

/** Plain-string title of a stored record in the account language (timeline item `title`). */
export const recordTitleText = (item: PlainItem, lang: SupportedLang): string =>
  renderTextRef(recordTitle(titledOf(item)), lang);

/** Plain-string subtitle, or undefined when the category has none for this record. */
export function recordSubtitleText(item: PlainItem, lang: SupportedLang): string | undefined {
  const ref = recordSubtitle(titledOf(item));
  if (ref === undefined) return undefined;
  const text = renderTextRef(ref, lang);
  return text === '' ? undefined : text;
}
