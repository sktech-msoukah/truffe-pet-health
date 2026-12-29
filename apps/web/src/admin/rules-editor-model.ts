// Pure helpers of the rules draft editor (009 T030) [US-068] [FR-200] [NFR-022]: immutable path updates, the parameter
// layout of each rule, content clean-up before validation, and the mapping of Zod and server issues to field messages.
import type { RuleCode } from '@truffe-pet-health/shared/rules/version';
import type { ZodError } from 'zod';

export type Path = readonly (string | number)[];
export type ParamKind = 'number' | 'date' | 'list';

/** Parameters of each rule (CL-02), in display order. Rules without parameters are not listed. */
export const PARAM_FIELDS: Partial<Record<RuleCode, readonly (readonly [string, ParamKind])[]>> = {
  'RULE-ID-1': [
    ['tattooCutoffDate', 'date'],
    ['transponderTransitionDate', 'date'],
  ],
  'RULE-RAB-2': [['minAgeDays', 'number']],
  'RULE-RAB-3': [['waitingDays', 'number']],
  'RULE-TRV-1': [['species', 'list']],
  'RULE-PSP-1': [
    ['transitionDate', 'date'],
    ['legacyAcceptedUntil', 'date'],
  ],
  'RULE-ECH-1': [
    ['territories', 'list'],
    ['minHours', 'number'],
    ['maxHours', 'number'],
    ['species', 'list'],
  ],
  'RULE-NB-1': [['maxAnimals', 'number']],
};

export function getIn(value: unknown, path: Path): unknown {
  let current = value;
  for (const step of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string | number, unknown>)[step];
  }
  return current;
}

/** Copy of `value` with `next` at `path` (objects and arrays on the way are copied, never mutated). */
export function setIn<T>(value: T, path: Path, next: unknown): T {
  const [head, ...rest] = path;
  if (head === undefined) return next as T;
  const base = (value !== null && typeof value === 'object' ? value : {}) as Record<
    string | number,
    unknown
  >;
  const copy: Record<string | number, unknown> | unknown[] = Array.isArray(base)
    ? [...base]
    : { ...base };
  (copy as Record<string | number, unknown>)[head] = setIn(base[head], rest, next);
  return copy as T;
}

export function removeAt<T>(list: readonly T[], index: number): T[] {
  return list.filter((_, i) => i !== index);
}

export const blankLocalised = (): { fr: string; en: string } => ({ fr: '', en: '' });

const isBlank = (value: unknown): boolean => value === undefined || value === null || value === '';

/**
 * Content ready for validation: empty optional blocks (rule verification, CELEX number, note link) are dropped so
 * that leaving them blank is not an error, while a half-filled block is still reported.
 */
export function cleanContent<T>(content: T): T {
  const copy = structuredClone(content) as Record<string, unknown>;
  const rules = copy.rules as Record<string, Record<string, unknown>> | undefined;
  for (const rule of Object.values(rules ?? {})) {
    const verified = rule.lastVerified as { date?: unknown; source?: unknown } | undefined;
    if (verified !== undefined && isBlank(verified.date) && isBlank(verified.source)) {
      delete rule.lastVerified;
    }
    for (const entry of (rule.legalBasis as { celex?: unknown }[] | undefined) ?? []) {
      if (isBlank(entry.celex)) delete entry.celex;
    }
  }
  const notes = copy.nationalNotes as {
    link?: { label?: Record<string, unknown>; url?: unknown };
  }[];
  for (const note of notes ?? []) {
    const link = note.link;
    if (
      link !== undefined &&
      isBlank(link.url) &&
      isBlank(link.label?.fr) &&
      isBlank(link.label?.en)
    ) {
      delete note.link;
    }
  }
  return copy as T;
}

// ---------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------

export interface FieldIssue {
  /** Path relative to the content document, joined with dots. */
  key: string;
  code: string;
  params: Record<string, unknown>;
}

/** Drops the body wrapper (`body`, `content`) so keys are relative to the content document. */
function contentKey(path: readonly unknown[]): string {
  const steps = path.map(String);
  if (steps[0] === 'body') steps.shift();
  if (steps[0] === 'content') steps.shift();
  return steps.join('.');
}

const NATIVE_TO_CODE: Record<string, string> = { invalid_type: 'required', too_small: 'required' };

export function issuesFromZod(error: ZodError): FieldIssue[] {
  return error.issues.map((issue) => {
    const params = (issue as { params?: Record<string, unknown> }).params ?? {};
    const custom = typeof params.code === 'string' ? params.code : undefined;
    return {
      key: contentKey(issue.path),
      code: custom ?? NATIVE_TO_CODE[issue.code] ?? issue.code,
      params,
    };
  });
}

/** `details.issues` of a 400 `VALIDATION_FAILED`, as the server sent them. */
export function issuesFromApi(details: Record<string, unknown> | undefined): FieldIssue[] {
  const raw = details?.issues;
  if (!Array.isArray(raw)) return [];
  const out: FieldIssue[] = [];
  for (const item of raw as unknown[]) {
    if (item === null || typeof item !== 'object') continue;
    const issue = item as { path?: unknown; code?: unknown; params?: unknown };
    if (!Array.isArray(issue.path) || typeof issue.code !== 'string') continue;
    out.push({
      key: contentKey(issue.path),
      code: NATIVE_TO_CODE[issue.code] ?? issue.code,
      params:
        issue.params !== null && typeof issue.params === 'object'
          ? (issue.params as Record<string, unknown>)
          : {},
    });
  }
  return out;
}

/** i18n key of a content issue: the editor's own messages first, then the shared `errors:issue.*` catalogue. */
const EDITOR_CODES: Record<string, string> = {
  out_of_bounds: 'outOfBounds',
  missing_translation: 'missingTranslation',
  invalid_link: 'invalidLink',
  date_order: 'dateOrder',
  unknown_country: 'unknownCountry',
  missing_zone: 'missingZone',
  invalid_zone: 'invalidZone',
  invalid_characters: 'invalidCharacters',
};

export function issueMessage(
  t: (key: string, options?: Record<string, unknown>) => string,
  issue: FieldIssue,
): string {
  const own = EDITOR_CODES[issue.code];
  if (own) return t(`rules:admin.editor.error.${own}`, issue.params);
  return t(`errors:issue.${issue.code}`, {
    ...issue.params,
    defaultValue: t('errors:validation'),
  });
}

/** First message per field key. */
export function messagesByKey(
  t: (key: string, options?: Record<string, unknown>) => string,
  issues: readonly FieldIssue[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) out[issue.key] ??= issueMessage(t, issue);
  return out;
}

/** `details.reason` (snake case) as the camel-case key of `errors:reason.*`. */
export function reasonKey(reason: string): string {
  return reason.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
}
