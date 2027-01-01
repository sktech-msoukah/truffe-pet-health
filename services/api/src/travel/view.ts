// Wire views of travel results (spec 010 CL-10, CL-12, CL-14; D1) [FR-162] [FR-166] [FR-170].
// A stored result holds no text: the legal basis, the links and the national notes are read from the IMMUTABLE content
// of the version it used, in the caller's language. Never carries `publishedBy*` or a verification author (009 OQ-13).
import type {
  StoredCheckResult,
  TravelCheckResult,
  TravelLink,
} from '@truffe-pet-health/shared/api/travel';
import type { RulesVersionContent } from '@truffe-pet-health/shared/rules/version';
import { RulesContentInvalid, loadContent, readCatalog } from '../rules/catalog.ts';
import type { ResultCore, StoredItem } from './hash.ts';

export type TravelLang = 'fr' | 'en';
type WireItem = TravelCheckResult['tripItems'][number];
type WireNote = TravelCheckResult['nationalNotes'][number];

/** A stored `CheckResult` item as read (`PK`/`SK` and storage attributes ignored). */
export interface StoredResultRecord extends ResultCore {
  evaluatedAt: string;
  trigger: StoredCheckResult['trigger'];
  resultHash: string;
}

const link = (
  l: { label: Record<TravelLang, string>; url: string },
  lang: TravelLang,
): TravelLink => ({
  label: l.label[lang],
  url: l.url,
});

/** Maps a stored item to the wire item: `lastVerifiedOn` and `stale` move into `rule` with the legal basis. */
export function toWireItem(
  item: StoredItem,
  content: RulesVersionContent | null,
  version: string | null,
  lang: TravelLang,
): WireItem {
  const { lastVerifiedOn, stale, ...rest } = item;
  const rule = content?.rules[item.ruleCode];
  return {
    ...rest,
    ...(rule === undefined || version === null
      ? {}
      : {
          rule: {
            code: item.ruleCode,
            version,
            lastVerifiedOn,
            stale,
            citations: rule.legalBasis.map((b) => b.citation[lang]),
            links: rule.links.map((l) => link(l, lang)),
          },
        }),
  };
}

/** National notes by id, in the order of `ids`, in `lang`; ids absent from the content are dropped. */
export function nationalNotesView(
  ids: readonly string[],
  content: RulesVersionContent | null,
  lang: TravelLang,
): WireNote[] {
  if (content === null) return [];
  return ids.flatMap((id) => {
    const note = content.nationalNotes.find((n) => n.noteId === id);
    return note === undefined
      ? []
      : [
          {
            noteId: note.noteId,
            destination: note.destination,
            text: note.text[lang],
            legalBasis: note.legalBasis[lang],
            ...(note.link === undefined ? {} : { link: link(note.link, lang) }),
          },
        ];
  });
}

/** `TravelCheckResult` of a result core (what the quick check and the trip view return). */
export function toCheckResultView(
  core: ResultCore,
  evaluatedAt: string,
  content: RulesVersionContent | null,
  lang: TravelLang,
): TravelCheckResult {
  const version = core.rules?.version ?? null;
  const wire = (i: StoredItem): WireItem => toWireItem(i, content, version, lang);
  return {
    evaluatedAt,
    overall: core.overall,
    reason: core.reason,
    entry: core.entry,
    rules: core.rules,
    tripItems: core.tripItems.map(wire),
    pets: core.pets.map((p) => ({
      petId: p.petId,
      overall: p.overall,
      items: p.items.map(wire),
      ...(p.nationalNoteIds === undefined ? {} : { nationalNoteIds: p.nationalNoteIds }),
    })),
    nationalNotes: nationalNotesView(core.nationalNoteIds, content, lang),
    notCoveredLink:
      core.overall === 'not_covered' && content !== null
        ? link(
            {
              label: content.coverage.notCoveredLink.label,
              url: content.coverage.notCoveredLink.url,
            },
            lang,
          )
        : null,
  };
}

/** A stored result of the history (`StoredCheckResult`). */
export const toStoredResultView = (
  record: StoredResultRecord,
  content: RulesVersionContent | null,
  lang: TravelLang,
): StoredCheckResult => ({
  ...toCheckResultView(record, record.evaluatedAt, content, lang),
  trigger: record.trigger,
  resultHash: record.resultHash,
  engineVersion: record.engineVersion,
});

/** Reads a stored `CheckResult` DynamoDB item (storage keys dropped). */
export function resultFromItem(item: Record<string, unknown>): StoredResultRecord {
  return {
    evaluatedAt: String(item.evaluatedAt),
    trigger: item.trigger as StoredResultRecord['trigger'],
    resultHash: String(item.resultHash),
    engineVersion: String(item.engineVersion),
    rules: (item.rules ?? null) as StoredResultRecord['rules'],
    overall: item.overall as StoredResultRecord['overall'],
    reason: (item.reason ?? null) as StoredResultRecord['reason'],
    entry: (item.entry ?? null) as StoredResultRecord['entry'],
    tripItems: (item.tripItems ?? []) as StoredItem[],
    pets: (item.pets ?? []) as StoredResultRecord['pets'],
    nationalNoteIds: (item.nationalNoteIds ?? []) as string[],
  };
}

/**
 * The immutable content of the version a stored result used (cached by checksum), for the legal basis in the caller's
 * language. `null` when the result has no version, the version left the catalogue, or its content is invalid.
 */
export async function loadResultContent(
  rules: { version: string } | null,
): Promise<RulesVersionContent | null> {
  if (rules === null) return null;
  const catalog = await readCatalog();
  const entry = catalog.published.find((e) => e.versionId === rules.version);
  if (entry === undefined) return null;
  try {
    return await loadContent(entry, catalog.packId);
  } catch (err) {
    if (err instanceof RulesContentInvalid) return null;
    throw err;
  }
}
