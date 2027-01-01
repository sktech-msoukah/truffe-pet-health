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
import enAccount from './en/account.json';
import enAdmin from './en/admin.json';
import enAuth from './en/auth.json';
import enCalendar from './en/calendar.json';
import enReminders from './en/reminders.json';
import enNotifications from './en/notifications.json';
import enRecords from './en/records.json';
import enDashboard from './en/dashboard.json';
import enDocuments from './en/documents.json';
import enContacts from './en/contacts.json';
import enImports from './en/imports.json';
import enFeedback from './en/feedback.json';
import enCommon from './en/common.json';
import enEmail from './en/email.json';
import enLegal from './en/legal.json';
import enErrors from './en/errors.json';
import enPets from './en/pets.json';
import enPwa from './en/pwa.json';
import enReference from './en/reference.json';
import enSettings from './en/settings.json';
import enRules from './en/rules.json';
import enReports from './en/reports.json';
import frAccount from './fr/account.json';
import frAdmin from './fr/admin.json';
import frAuth from './fr/auth.json';
import frCalendar from './fr/calendar.json';
import frReminders from './fr/reminders.json';
import frNotifications from './fr/notifications.json';
import frRecords from './fr/records.json';
import frDashboard from './fr/dashboard.json';
import frDocuments from './fr/documents.json';
import frContacts from './fr/contacts.json';
import frImports from './fr/imports.json';
import frFeedback from './fr/feedback.json';
import frCommon from './fr/common.json';
import frEmail from './fr/email.json';
import frLegal from './fr/legal.json';
import frErrors from './fr/errors.json';
import frPets from './fr/pets.json';
import frPwa from './fr/pwa.json';
import frReference from './fr/reference.json';
import frSettings from './fr/settings.json';
import frRules from './fr/rules.json';
import frReports from './fr/reports.json';

/** Supported languages, default first. */
export const SUPPORTED_LANGS = ['fr', 'en'] as const;
export type SupportedLang = (typeof SUPPORTED_LANGS)[number];

/** French is the default and fallback language (FR-033). */
export const DEFAULT_LANG: SupportedLang = 'fr';

/** Namespaces (one JSON file per namespace and language). */
export const NAMESPACES = [
  'common',
  'auth',
  'settings',
  'pwa',
  'errors',
  'reference',
  'email',
  'account',
  'legal',
  'admin',
  'pets',
  'calendar',
  'reminders',
  'notifications',
  'records',
  'dashboard',
  'documents',
  'contacts',
  'imports',
  'feedback',
  'rules',
  'reports',
] as const;
export type Namespace = (typeof NAMESPACES)[number];
export const DEFAULT_NAMESPACE: Namespace = 'common';

/** Shape of the `common` namespace; the French catalogue is the reference. */
export type CommonMessages = typeof frCommon;

/** Message shape per namespace (add an entry with each new namespace). */
export interface NamespaceMessages {
  common: CommonMessages;
  auth: typeof frAuth;
  settings: typeof frSettings;
  pwa: typeof frPwa;
  errors: typeof frErrors;
  reference: typeof frReference;
  email: typeof frEmail;
  account: typeof frAccount;
  legal: typeof frLegal;
  admin: typeof frAdmin;
  pets: typeof frPets;
  calendar: typeof frCalendar;
  reminders: typeof frReminders;
  notifications: typeof frNotifications;
  records: typeof frRecords;
  dashboard: typeof frDashboard;
  documents: typeof frDocuments;
  contacts: typeof frContacts;
  imports: typeof frImports;
  feedback: typeof frFeedback;
  rules: typeof frRules;
  reports: typeof frReports;
}

/** Messages of every namespace for one language. */
export type LanguageResources = { [N in Namespace]: NamespaceMessages[N] };

/** Messages of the web app for one language (no server-only `email` namespace). */
export type WebLanguageResources = Omit<LanguageResources, 'email'>;

/**
 * Resources for the web app: every namespace except the server-only `email` one, which is
 * kept out of the browser bundle (a separate object so bundlers can drop the email catalogues).
 */
export const webResources: Readonly<Record<SupportedLang, WebLanguageResources>> = {
  fr: {
    common: frCommon,
    auth: frAuth,
    settings: frSettings,
    pwa: frPwa,
    errors: frErrors,
    reference: frReference,
    account: frAccount,
    legal: frLegal,
    admin: frAdmin,
    pets: frPets,
    calendar: frCalendar,
    reminders: frReminders,
    notifications: frNotifications,
    records: frRecords,
    dashboard: frDashboard,
    documents: frDocuments,
    contacts: frContacts,
    imports: frImports,
    feedback: frFeedback,
    rules: frRules,
    reports: frReports,
  },
  en: {
    common: enCommon,
    auth: enAuth,
    settings: enSettings,
    pwa: enPwa,
    errors: enErrors,
    reference: enReference,
    account: enAccount,
    legal: enLegal,
    admin: enAdmin,
    pets: enPets,
    calendar: enCalendar,
    reminders: enReminders,
    notifications: enNotifications,
    records: enRecords,
    dashboard: enDashboard,
    documents: enDocuments,
    contacts: enContacts,
    imports: enImports,
    feedback: enFeedback,
    rules: enRules,
    reports: enReports,
  },
};

/** Namespaces shipped to the browser (all but `email`). */
export const WEB_NAMESPACES = NAMESPACES.filter(
  (ns): ns is Exclude<Namespace, 'email'> => ns !== 'email',
);

/** Typed resources of every namespace (API, emails, documents). */
export const resources: Readonly<Record<SupportedLang, LanguageResources>> = {
  fr: { ...webResources.fr, email: frEmail },
  en: { ...webResources.en, email: enEmail },
};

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

/** Locale-aware formatting helpers (FR-019). */
export * from './format.ts';
