/**
 * Language codes of the catalogues (leaf module, CL-25): kept out of `./index.ts` so that code needing only the codes
 * (schemas, repositories) does not bundle the JSON catalogues.
 */

/** Supported languages, default first. */
export const SUPPORTED_LANGS = ['fr', 'en'] as const;
export type SupportedLang = (typeof SUPPORTED_LANGS)[number];

/** French is the default and fallback language (FR-033). */
export const DEFAULT_LANG: SupportedLang = 'fr';

/** True when `value` is one of the supported language codes. */
export function isSupportedLang(value: unknown): value is SupportedLang {
  return typeof value === 'string' && (SUPPORTED_LANGS as readonly string[]).includes(value);
}

/** localStorage key of the visitor's explicit language choice (FR-033). */
export const LANG_STORAGE_KEY = 'truffe.lang';

/** Language of a browser that exposes languages, none of them supported (FR-033). */
export const NON_SUPPORTED_BROWSER_LANG: SupportedLang = 'en';

/**
 * Picks the language from BCP 47 browser tags (for example `navigator.languages`),
 * following FR-033 (single source of truth for every client):
 * - the first `fr*`/`en*` tag wins (`fr-BE` gives `fr`, `en-GB` gives `en`);
 * - tags exposed but none supported (for example only `de-DE`) give `en`;
 * - no tag at all (empty list or blank tags) gives the default `fr`.
 */
export function matchSupportedLang(tags: readonly string[]): SupportedLang {
  const usable = tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0);
  if (usable.length === 0) return DEFAULT_LANG;
  for (const tag of usable) {
    const base = tag.toLowerCase().split(/[-_]/)[0];
    if (isSupportedLang(base)) return base;
  }
  return NON_SUPPORTED_BROWSER_LANG;
}

/**
 * Detection order for visitors (FR-033): a valid stored choice wins, then the
 * browser tags (`matchSupportedLang`). Pure: callers read storage and navigator.
 */
export function resolveVisitorLang(
  stored: string | null | undefined,
  browserTags: readonly string[],
): SupportedLang {
  return isSupportedLang(stored) ? stored : matchSupportedLang(browserTags);
}
