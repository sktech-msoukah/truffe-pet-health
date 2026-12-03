/**
 * Completeness check of the message catalogues (PFR-021, NFR-023).
 *
 * Pure logic (no file system access) so it can be unit-tested; the CLI wrapper is
 * `scripts/check-i18n.ts`. Every language is compared with the reference language:
 * same namespaces, same keys, no empty value, valid ICU syntax and identical
 * placeholders (argument names and rich-text tags).
 */
import {
  type MessageFormatElement,
  isArgumentElement,
  isDateElement,
  isNumberElement,
  isPluralElement,
  isSelectElement,
  isTagElement,
  isTimeElement,
  parse,
} from '@formatjs/icu-messageformat-parser';

/** Parsed JSON of every namespace, per language: `{ fr: { common: {...} } }`. */
export type CatalogueSet = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

export type I18nIssueKind =
  | 'missing-language'
  | 'unexpected-language'
  | 'missing-namespace'
  | 'extra-namespace'
  | 'invalid-catalogue'
  | 'missing-key'
  | 'extra-key'
  | 'invalid-value'
  | 'empty-value'
  | 'syntax-error'
  | 'placeholder-mismatch';

export interface I18nIssue {
  kind: I18nIssueKind;
  lang: string;
  namespace?: string;
  key?: string;
  message: string;
}

export interface CheckOptions {
  /** Language every other language is compared with (the default language). */
  reference: string;
  /** Languages that must be present; any other language is reported. */
  expectedLangs?: readonly string[];
}

/** Flat view of one catalogue: dotted key → value (non-object leaves only). */
type FlatCatalogue = Map<string, unknown>;

interface ParsedCatalogue {
  flat: FlatCatalogue;
  placeholders: Map<string, string[]>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Flattens nested objects into dotted keys (the i18next key separator). */
export function flattenCatalogue(
  tree: Readonly<Record<string, unknown>>,
  prefix = '',
): FlatCatalogue {
  const flat: FlatCatalogue = new Map();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (isPlainObject(value)) {
      for (const [k, v] of flattenCatalogue(value, path)) flat.set(k, v);
    } else {
      flat.set(path, value);
    }
  }
  return flat;
}

function collectPlaceholders(elements: readonly MessageFormatElement[], out: Set<string>): void {
  for (const el of elements) {
    if (isArgumentElement(el) || isNumberElement(el) || isDateElement(el) || isTimeElement(el)) {
      out.add(`{${el.value}}`);
    } else if (isSelectElement(el) || isPluralElement(el)) {
      out.add(`{${el.value}}`);
      for (const option of Object.values(el.options)) collectPlaceholders(option.value, out);
    } else if (isTagElement(el)) {
      out.add(`<${el.value}>`);
      collectPlaceholders(el.children, out);
    }
  }
}

/**
 * Returns the sorted placeholders of an ICU message: arguments as `{name}` and
 * rich-text tags as `<tag>`. Throws a `SyntaxError` when the message is not valid ICU.
 */
export function extractPlaceholders(message: string): string[] {
  const found = new Set<string>();
  collectPlaceholders(parse(message), found);
  return [...found].sort();
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function format(list: readonly string[]): string {
  return list.length === 0 ? '(none)' : list.join(', ');
}

/** Validates the leaves of one catalogue; returns the placeholders of valid messages. */
function checkValues(
  lang: string,
  namespace: string,
  flat: FlatCatalogue,
  issues: I18nIssue[],
): Map<string, string[]> {
  const placeholders = new Map<string, string[]>();
  for (const [key, value] of flat) {
    if (typeof value !== 'string') {
      issues.push({
        kind: 'invalid-value',
        lang,
        namespace,
        key,
        message: `${lang}/${namespace}: "${key}" must be a string or an object (got ${Array.isArray(value) ? 'array' : typeof value})`,
      });
      continue;
    }
    if (value.trim() === '') {
      issues.push({
        kind: 'empty-value',
        lang,
        namespace,
        key,
        message: `${lang}/${namespace}: "${key}" is empty`,
      });
      continue;
    }
    try {
      placeholders.set(key, extractPlaceholders(value));
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      issues.push({
        kind: 'syntax-error',
        lang,
        namespace,
        key,
        message: `${lang}/${namespace}: "${key}" is not valid ICU MessageFormat (${reason})`,
      });
    }
  }
  return placeholders;
}

/**
 * Checks a set of catalogues and returns every issue found (an empty array means
 * the catalogues are complete and consistent).
 */
export function checkCatalogues(catalogues: CatalogueSet, options: CheckOptions): I18nIssue[] {
  const issues: I18nIssue[] = [];
  const { reference } = options;
  const langs = Object.keys(catalogues);

  for (const lang of options.expectedLangs ?? []) {
    if (!langs.includes(lang)) {
      issues.push({
        kind: 'missing-language',
        lang,
        message: `${lang}: no catalogue for this supported language`,
      });
    }
  }
  if (options.expectedLangs) {
    for (const lang of langs) {
      if (!options.expectedLangs.includes(lang)) {
        issues.push({
          kind: 'unexpected-language',
          lang,
          message: `${lang}: catalogue folder for a language missing from SUPPORTED_LANGS`,
        });
      }
    }
  }

  const refNamespaces = catalogues[reference];
  if (refNamespaces === undefined) {
    if (!issues.some((i) => i.kind === 'missing-language' && i.lang === reference)) {
      issues.push({
        kind: 'missing-language',
        lang: reference,
        message: `${reference}: reference language has no catalogue`,
      });
    }
    return issues;
  }

  // Validate every catalogue on its own, keeping the flat keys and placeholders.
  const parsed = new Map<string, Map<string, ParsedCatalogue>>();
  for (const lang of langs) {
    const byNs = new Map<string, ParsedCatalogue>();
    for (const [namespace, tree] of Object.entries(catalogues[lang] ?? {})) {
      if (!isPlainObject(tree)) {
        issues.push({
          kind: 'invalid-catalogue',
          lang,
          namespace,
          message: `${lang}/${namespace}: the catalogue must be a JSON object`,
        });
        continue;
      }
      const flat = flattenCatalogue(tree);
      byNs.set(namespace, { flat, placeholders: checkValues(lang, namespace, flat, issues) });
    }
    parsed.set(lang, byNs);
  }

  const ref = parsed.get(reference) ?? new Map<string, ParsedCatalogue>();
  for (const lang of langs) {
    if (lang === reference) continue;
    const current = parsed.get(lang) ?? new Map<string, ParsedCatalogue>();

    for (const namespace of Object.keys(refNamespaces)) {
      if (!(namespace in (catalogues[lang] ?? {}))) {
        issues.push({
          kind: 'missing-namespace',
          lang,
          namespace,
          message: `${lang}: namespace "${namespace}" is missing`,
        });
      }
    }
    for (const namespace of Object.keys(catalogues[lang] ?? {})) {
      if (!(namespace in refNamespaces)) {
        issues.push({
          kind: 'extra-namespace',
          lang,
          namespace,
          message: `${lang}: namespace "${namespace}" does not exist in ${reference}`,
        });
      }
    }

    for (const [namespace, refCat] of ref) {
      const cat = current.get(namespace);
      if (cat === undefined) continue;
      for (const key of refCat.flat.keys()) {
        if (!cat.flat.has(key)) {
          issues.push({
            kind: 'missing-key',
            lang,
            namespace,
            key,
            message: `${lang}/${namespace}: "${key}" is missing`,
          });
        }
      }
      for (const key of cat.flat.keys()) {
        if (!refCat.flat.has(key)) {
          issues.push({
            kind: 'extra-key',
            lang,
            namespace,
            key,
            message: `${lang}/${namespace}: "${key}" does not exist in ${reference}`,
          });
        }
      }
      for (const [key, refPlaceholders] of refCat.placeholders) {
        const placeholders = cat.placeholders.get(key);
        if (placeholders === undefined || sameList(refPlaceholders, placeholders)) continue;
        issues.push({
          kind: 'placeholder-mismatch',
          lang,
          namespace,
          key,
          message: `${lang}/${namespace}: "${key}" placeholders ${format(placeholders)} differ from ${reference} ${format(refPlaceholders)}`,
        });
      }
    }
  }
  return issues;
}
