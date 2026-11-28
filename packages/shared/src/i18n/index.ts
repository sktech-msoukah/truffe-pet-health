/**
 * FR/EN message catalogues shared by the web app, emails and generated documents
 * (PFR-020, PFR-021, NFR-023, F-008).
 *
 * Message syntax: ICU MessageFormat (`{name}`, `{count, plural, one {…} other {…}}`),
 * formatted at runtime by i18next with the `i18next-icu` plugin. Plurals stay inside
 * one key, so every language has exactly the same key set. Apostrophes are written
 * as the typographic `’` (a straight `'` is an ICU escape character).
 *
 * The completeness check lives in `./check.ts` (run by `npm run i18n:check`).
 */
import enCommon from './en/common.json';
import frCommon from './fr/common.json';

/** Supported languages, default first. */
export const SUPPORTED_LANGS = ['fr', 'en'] as const;
export type SupportedLang = (typeof SUPPORTED_LANGS)[number];

/** French is the default and fallback language (FR-033). */
export const DEFAULT_LANG: SupportedLang = 'fr';

/** Namespaces (one JSON file per namespace and language). */
export const NAMESPACES = ['common'] as const;
export type Namespace = (typeof NAMESPACES)[number];
export const DEFAULT_NAMESPACE: Namespace = 'common';

/** Shape of the `common` namespace; the French catalogue is the reference. */
export type CommonMessages = typeof frCommon;

/** Message shape per namespace (add an entry with each new namespace). */
export interface NamespaceMessages {
  common: CommonMessages;
}

/** Messages of every namespace for one language. */
export type LanguageResources = { [N in Namespace]: NamespaceMessages[N] };

/** Typed resources, ready for `i18next.init({ resources })`. */
export const resources: Readonly<Record<SupportedLang, LanguageResources>> = {
  fr: { common: frCommon },
  en: { common: enCommon },
};

/** True when `value` is one of the supported language codes. */
export function isSupportedLang(value: unknown): value is SupportedLang {
  return typeof value === 'string' && (SUPPORTED_LANGS as readonly string[]).includes(value);
}

/**
 * Picks the first supported language from a list of BCP 47 tags (for example
 * `navigator.languages`): `fr-BE` gives `fr`, `en-GB` gives `en`. Falls back to `fr`.
 */
export function matchSupportedLang(tags: readonly string[]): SupportedLang {
  for (const tag of tags) {
    const base = tag.trim().toLowerCase().split(/[-_]/)[0];
    if (isSupportedLang(base)) return base;
  }
  return DEFAULT_LANG;
}
