/**
 * i18n runtime of the web shell (T058, PLT-03, PFR-020, FR-032, FR-033).
 *
 * - i18next + `i18next-icu` (ICU MessageFormat) with the shared FR/EN catalogues.
 * - Detection order: stored choice (`localStorage['truffe.lang']`) → `navigator.languages`
 *   (first `fr*`/`en*` tag; a browser exposing only other languages gets English, FR-033)
 *   → `fr` when the browser exposes no language at all (DEFAULT_LANG). The rule itself is
 *   `resolveVisitorLang()` / `matchSupportedLang()` of `@truffe-pet-health/shared/i18n`
 *   (single source of truth); this module only reads storage and `navigator`.
 * - Every storage access is wrapped in try/catch (private mode, blocked storage).
 * - `<html lang>` follows the active language.
 *
 * The account language (FR-033, signed-in users) is applied later through `setLanguage()`.
 */
import {
  DEFAULT_LANG,
  DEFAULT_NAMESPACE,
  LANG_STORAGE_KEY,
  WEB_NAMESPACES,
  NON_SUPPORTED_BROWSER_LANG,
  SUPPORTED_LANGS,
  isSupportedLang,
  matchSupportedLang,
  resolveVisitorLang,
  webResources,
  type NamespaceMessages,
  type SupportedLang,
} from '@truffe-pet-health/shared/i18n';
import i18next, { type i18n as I18n } from 'i18next';
import ICU from 'i18next-icu';
import { initReactI18next } from 'react-i18next';
// Type-only: the 010 lazy namespaces (loaded by travel/i18n.ts, never in the entry chunk).
import type enRulesTravel from '@truffe-pet-health/shared/i18n/en/rules-travel.json';
import type enTravel from '@truffe-pet-health/shared/i18n/en/travel.json';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: typeof DEFAULT_NAMESPACE;
    resources: Omit<NamespaceMessages, 'rules'> & {
      rules: NamespaceMessages['rules'] & typeof enRulesTravel;
      travel: typeof enTravel;
    };
  }
}

/** Language used when the browser exposes languages, none of them supported (FR-033). */
export const NON_FRENCH_BROWSER_LANG: SupportedLang = NON_SUPPORTED_BROWSER_LANG;

export type { SupportedLang };
export { LANG_STORAGE_KEY, SUPPORTED_LANGS };

/** Returns `window.localStorage`, or null when unavailable (the getter itself may throw). */
function getStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Reads the stored language choice; null when absent, invalid or storage is unavailable. */
export function readStoredLang(storage: Storage | null = getStorage()): SupportedLang | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(LANG_STORAGE_KEY);
    return isSupportedLang(value) ? value : null;
  } catch {
    return null;
  }
}

/** Persists the language choice; silently ignored when storage is unavailable. */
export function storeLang(lang: SupportedLang, storage: Storage | null = getStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Private mode or quota: the choice simply lasts for this page only.
  }
}

/** Browser language tags, most preferred first (empty when unknown). */
function getBrowserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  const languages: readonly string[] | undefined = navigator.languages;
  if (languages && languages.length > 0) return languages;
  return navigator.language ? [navigator.language] : [];
}

/** Picks the language from browser tags (FR-033); alias of the shared `matchSupportedLang`. */
export const langFromBrowser: (tags: readonly string[]) => SupportedLang = matchSupportedLang;

export interface DetectionEnv {
  storage?: Storage | null;
  languages?: readonly string[];
}

/** Detection order: stored choice → browser languages → `fr`. */
export function detectLanguage(env: DetectionEnv = {}): SupportedLang {
  const storage = 'storage' in env ? (env.storage ?? null) : getStorage();
  return resolveVisitorLang(readStoredLang(storage), env.languages ?? getBrowserLanguages());
}

/** Sets `<html lang>` to the active language. */
export function applyDocumentLang(
  lang: string,
  doc: Document | undefined = globalThis.document,
): void {
  if (doc) doc.documentElement.lang = lang;
}

/** Creates and initialises an i18next instance bound to react-i18next. */
export async function createI18n(lng: SupportedLang): Promise<I18n> {
  const instance = i18next.createInstance();
  instance.use(new ICU()).use(initReactI18next);
  await instance.init({
    lng,
    resources: webResources,
    supportedLngs: SUPPORTED_LANGS,
    fallbackLng: DEFAULT_LANG,
    ns: WEB_NAMESPACES,
    defaultNS: DEFAULT_NAMESPACE,
    // React escapes output; i18next-icu does not apply escapeValue anyway.
    interpolation: { escapeValue: false },
    returnNull: false,
    react: { useSuspense: false },
  });
  instance.on('languageChanged', (next) => {
    applyDocumentLang(next);
  });
  return instance;
}

let appInstance: I18n | null = null;

export interface InitI18nOptions {
  /** Forces a language (tests, account language); otherwise detected. */
  lng?: SupportedLang;
  /** Detection inputs (tests); defaults to the real browser environment. */
  env?: DetectionEnv;
}

/**
 * Initialises the app-wide i18n instance (called once by `bootstrap()` before render)
 * and updates `<html lang>`. Calling it again re-initialises (tests).
 */
export async function initI18n(options: InitI18nOptions = {}): Promise<I18n> {
  const lng = options.lng ?? detectLanguage(options.env);
  appInstance = await createI18n(lng);
  applyDocumentLang(lng);
  return appInstance;
}

/** The app-wide instance; throws when `initI18n()` has not run. */
export function getI18n(): I18n {
  if (!appInstance) throw new Error('initI18n() must be called before getI18n()');
  return appInstance;
}

/** Current language of an instance, narrowed to a supported language. */
export function currentLang(instance: I18n): SupportedLang {
  const lang = instance.resolvedLanguage ?? instance.language;
  return isSupportedLang(lang) ? lang : DEFAULT_LANG;
}

/** Switches language, persists the choice and updates `<html lang>`. */
export async function setLanguage(lang: SupportedLang, instance: I18n = getI18n()): Promise<void> {
  await instance.changeLanguage(lang);
  storeLang(lang);
  applyDocumentLang(lang);
}

/**
 * Applies the account language returned by `GET /v1/me/session` (CL-11, FR-033): it
 * overrides the browser-detected or stored visitor language.
 */
export async function applyAccountLanguage(
  lang: SupportedLang,
  instance: I18n = getI18n(),
): Promise<void> {
  if (currentLang(instance) === lang) return;
  await setLanguage(lang, instance);
}
