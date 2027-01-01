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

import { DEFAULT_LANG, SUPPORTED_LANGS, isSupportedLang, type SupportedLang } from './langs.ts';

export { DEFAULT_LANG, SUPPORTED_LANGS, isSupportedLang, type SupportedLang };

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
  // PURE annotations: a bundle that never reads `resources` drops all the catalogues (web entry chunk, T021).
  fr: /* @__PURE__ */ Object.assign({}, webResources.fr, { email: frEmail }),
  en: /* @__PURE__ */ Object.assign({}, webResources.en, { email: enEmail }),
};

export {
  LANG_STORAGE_KEY,
  NON_SUPPORTED_BROWSER_LANG,
  matchSupportedLang,
  resolveVisitorLang,
} from './langs.ts';

/** Locale-aware formatting helpers (FR-019). */
export * from './format.ts';
