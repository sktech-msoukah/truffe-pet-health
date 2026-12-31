// Record views (CL-04, CL-06, CL-13, CL-14; plan D6, D13; contract `RecordView`) [FR-063] [FR-069] [FR-081] [FR-082].
// Computed values (rabies classification, warnings, `countsForTravel`, course status) are derived at READ time and
// never stored (D6). `documents` is always `[]` until 006, `origin` is an object, `linkedReminders` and `warnings`
// are always present (D13). Title and subtitle of the timeline are plain strings rendered here from the shared
// `recordTitle` / `recordSubtitle` references with the shared i18n catalogues in the account language (R-4).
import { resources, type SupportedLang } from '@truffe-pet-health/shared/i18n';
import type { HealthRecordCategory } from '@truffe-pet-health/shared/model/keys';
import type { CourseStatus, RecordView } from '@truffe-pet-health/shared/api/records';
import { echinococcusCountsForTravel } from '@truffe-pet-health/shared/records/echinococcus';
import {
  classifyRabies,
  type RabiesClassificationContext,
  type RabiesVaccinationLike,
} from '@truffe-pet-health/rules-engine';
import {
  recordSubtitle,
  recordTitle,
  type TextRef,
  type TitledRecord,
} from '@truffe-pet-health/shared/records/titles';
import { getContactItem } from '../contacts/repository.ts';
import { batchGetDocuments, queryRecordLinks } from '../documents/repository.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { describeLinkedReminders, type LinkedReminderRow } from './linked-series.ts';
import type { PetMetaItem } from '../platform/ownership.ts';
import { loadRecordClassificationInputs } from '../rules/rabies-status.ts';

/** Attributes of the item that never reach the client (keys, owner, derived search text, 007 internals). */
const HIDDEN_ATTRIBUTES = new Set([
  'PK',
  'SK',
  'LSI1SK',
  'LSI2SK',
  'GSI1PK',
  'GSI1SK',
  'GSI2PK',
  'GSI2SK',
  'entityType',
  'ownerId',
  'searchText',
  'origin',
  'importId',
  'proposalId',
  'confirmedBy',
  'confirmedAt',
  'editedFields',
  'sourceDocumentId',
  'sourcePage',
  'docLinkCount',
]);

export interface ViewContext {
  /** The owner's local date (course status). */
  today: string;
  linkedReminders: readonly LinkedReminderRow[];
  /** Rabies vaccinations of the pet (computed classification of a rabies vaccination without an owner value). */
  rabiesHistory?: readonly RabiesVaccinationLike[] | undefined;
  /**
   * Facts and parameters of RULE-RAB-1/2/3 for the chain (CL-07). `null`: the rules are unavailable, the computed value
   * is `unknown`. Absent: the rules are not applied (every vaccination counts).
   */
  rabiesContext?: RabiesClassificationContext | null | undefined;
  /** Full course status of a medication (T014 `courses.ts`: next dose, recorded doses); else a derived one. */
  course?: CourseStatus | undefined;
  /** Linked documents (006-T), in link order; `[]` when none. */
  documents?: RecordView['documents'] | undefined;
  /** Resolved `vetContactId` (006-T); absent when the id is not set or dangling. */
  vetContact?: RecordView['vetContact'] | undefined;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Minimal course status from the stored fields only (no read): `stopped`, `ended` (last day passed) or `active`. */
export function deriveCourse(item: PlainItem, today: string): CourseStatus {
  const stoppedOn = str(item.stoppedOn);
  const lastDay = str(item.lastDay);
  const doseSeriesId = str(item.doseSeriesId);
  const state: CourseStatus['state'] =
    stoppedOn !== undefined
      ? 'stopped'
      : lastDay !== undefined && lastDay < today
        ? 'ended'
        : 'active';
  return {
    state,
    ...(stoppedOn === undefined ? {} : { stoppedOn }),
    ...(str(item.stopReason) === undefined ? {} : { stopReason: String(item.stopReason) }),
    ...(lastDay === undefined ? {} : { lastDay }),
    ...(doseSeriesId === undefined ? {} : { doseSeriesId }),
  };
}

/** `origin` object of CL-13 from the stored `origin` and the 007 attributes. */
function originOf(item: PlainItem): RecordView['origin'] {
  if (item.origin === 'ai-import') {
    return {
      type: 'ai-import',
      ...(str(item.importId) === undefined ? {} : { importId: String(item.importId) }),
      ...(str(item.confirmedAt) === undefined ? {} : { confirmedAt: String(item.confirmedAt) }),
      ...(str(item.confirmedBy) === undefined ? {} : { confirmedBy: String(item.confirmedBy) }),
      ...(Array.isArray(item.editedFields) && item.editedFields.length > 0
        ? { editedFields: (item.editedFields as unknown[]).map(String) }
        : {}),
      ...(str(item.sourceDocumentId) === undefined
        ? {}
        : { sourceDocumentId: String(item.sourceDocumentId) }),
      ...(typeof item.sourcePage === 'number' ? { sourcePage: item.sourcePage } : {}),
    };
  }
  return { type: 'manual' };
}

function rabiesViewOf(
  item: PlainItem,
  history: readonly RabiesVaccinationLike[] | undefined,
  context: RabiesClassificationContext | null | undefined,
): RecordView['rabiesClassification'] {
  if (item.category !== 'vaccination' || item.isRabies !== true) return undefined;
  const owner = str(item.rabiesClassification);
  if (owner !== undefined) {
    return { value: owner as 'booster', source: 'user', provisional: false };
  }
  if (context === null) return { value: 'unknown', source: 'computed', provisional: false };
  const value = classifyRabies(
    history ?? [],
    {
      recordId: String(item.recordId),
      date: String(item.date),
      validFrom: str(item.validFrom),
      validUntil: str(item.validUntil),
    },
    context,
  );
  return { value, source: 'computed', provisional: false };
}

/** Pure mapping of a stored record to its view (`RecordView`, strict about what leaves the service). */
export function toRecordView(item: PlainItem, ctx: ViewContext): RecordView {
  const view: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item)) {
    if (!HIDDEN_ATTRIBUTES.has(key) && value !== undefined) view[key] = value;
  }
  view.origin = originOf(item);
  // 007 (CL-28): a course saved by an import has no dose series until its reminder proposal is accepted ("Dose reminders not set").
  if (item.doseSeries === 'deferred' && str(item.doseSeriesId) !== undefined)
    delete view.doseSeries;
  view.documents = ctx.documents ?? [];
  if (ctx.vetContact !== undefined) view.vetContact = ctx.vetContact;
  view.linkedReminders = ctx.linkedReminders.map((row) => ({ ...row }));
  view.warnings =
    item.category === 'antiparasitic' &&
    item.type === 'echinococcus' &&
    item.administeredBy === 'owner'
      ? ['echinococcus_owner_not_counted']
      : [];
  const rabies = rabiesViewOf(item, ctx.rabiesHistory, ctx.rabiesContext);
  if (rabies !== undefined) view.rabiesClassification = rabies;
  // 010 (CL-07, F-18): the API `timeZone` is the stored `zone` (profile zone at save unless the owner chose one).
  if (item.category === 'antiparasitic' && str(item.zone) !== undefined) {
    view.timeZone = String(item.zone);
  }
  if (item.category === 'antiparasitic' && item.type === 'echinococcus') {
    view.countsForTravel = echinococcusCountsForTravel({
      type: str(item.type),
      administeredBy: str(item.administeredBy),
      time: str(item.time),
      vetName: str(item.vetName),
      clinic: str(item.clinic),
    });
  }
  if (item.category === 'medication') view.course = ctx.course ?? deriveCourse(item, ctx.today);
  return view as RecordView;
}

/**
 * The view with its reads: the linked series (GetItem each, <= 3 rows) and, for a rabies vaccination without an
 * owner value, the engine inputs (META, IDENT, rabies history, rules in force). `knownLinked` skips the series reads (create response).
 */
export async function loadRecordView(
  item: PlainItem,
  options: {
    today: string;
    knownLinked?: readonly LinkedReminderRow[] | undefined;
    course?: CourseStatus | undefined;
    /** An owner-checked `META` the caller already holds (saves the second read of the classification inputs). */
    pet?: PetMetaItem | undefined;
  },
): Promise<RecordView> {
  const petId = String(item.petId);
  const linkedReminders = options.knownLinked ?? (await describeLinkedReminders(petId, item));
  const needsHistory =
    item.category === 'vaccination' &&
    item.isRabies === true &&
    str(item.rabiesClassification) === undefined;
  const rabiesInputs = needsHistory
    ? await loadRecordClassificationInputs(
        String(item.ownerId),
        petId,
        options.today,
        options.pet === undefined ? {} : { pet: options.pet },
      )
    : undefined;
  const [documents, vetContact] = await Promise.all([
    loadRecordDocuments(item),
    loadRecordVetContact(item),
  ]);
  return toRecordView(item, {
    today: options.today,
    linkedReminders,
    rabiesHistory: rabiesInputs?.history,
    rabiesContext: rabiesInputs?.context,
    course: options.course,
    documents,
    vetContact,
  });
}

/** `names` and expression of the 006-T projection (`#status`, `#title`, `#pages` are reserved or common words). */
const DOCUMENT_PROJECTION = {
  expression: '#sk, #title, #docType, #docDate, #status, #pages, #expiresAt',
  names: {
    '#sk': 'SK',
    '#title': 'title',
    '#docType': 'docType',
    '#docDate': 'docDate',
    '#status': 'status',
    '#pages': 'pages',
    '#expiresAt': 'expiresAt',
  },
};

/**
 * 006-T: the documents linked to a record (`LINK#REC#` query + `BatchGetItem DOC#`, <= 20). The link query is skipped
 * when `docLinkCount` is 0 or absent. A document that is gone (purged, expired) is left out.
 */
async function loadRecordDocuments(item: PlainItem): Promise<RecordView['documents']> {
  if (!(typeof item.docLinkCount === 'number' && item.docLinkCount > 0)) return [];
  const sub = String(item.ownerId);
  const links = await queryRecordLinks(String(item.petId), String(item.recordId));
  if (links.length === 0) return [];
  const docs = await batchGetDocuments(
    sub,
    links.map((l) => l.docId),
    { projection: DOCUMENT_PROJECTION },
  );
  return docs.map((d) => {
    const summary: Record<string, unknown> = { docId: String(d.SK).replace(/^DOC#/, '') };
    for (const key of ['title', 'docType', 'docDate', 'status', 'pages'] as const) {
      if (d[key] !== undefined) summary[key] = d[key];
    }
    return summary as RecordView['documents'][number];
  });
}

/** 006-T: `GetItem CONTACT#` when `vetContactId` is set; a contact that is gone reads as none. */
async function loadRecordVetContact(item: PlainItem): Promise<RecordView['vetContact']> {
  const contactId = str(item.vetContactId);
  if (contactId === undefined) return undefined;
  const contact = await getContactItem(String(item.ownerId), contactId, false);
  if (contact === undefined) return undefined;
  return {
    contactId,
    ...(str(contact.clinicName) === undefined ? {} : { clinicName: String(contact.clinicName) }),
    ...(str(contact.vetName) === undefined ? {} : { vetName: String(contact.vetName) }),
    ...(str(contact.phoneE164) === undefined ? {} : { phoneE164: String(contact.phoneE164) }),
    ...(str(contact.email) === undefined ? {} : { email: String(contact.email) }),
    emergency: contact.emergency === true,
  };
}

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
