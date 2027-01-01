// Inventory of every browser storage item the app uses [FR-030] [NFR-021] [NFR-033].
// Keep it in sync with the "Cookies and local storage" table of the privacy policy
// (packages/shared/src/legal/content/<lang>/privacy.v1.md): storage-inventory.test.ts checks that
// every key used in `apps/web/src` is listed here and that each `policyMarker` appears in both files.
// No tracker, analytics or advertising storage exists, so no consent banner is needed.
import { LANG_STORAGE_KEY } from '@truffe-pet-health/shared/i18n/langs';

export type StorageKind = 'localStorage' | 'sessionStorage' | 'cache';

export interface StorageItem {
  /** Key, key prefix (ending with `*`) or cache description. */
  key: string;
  store: StorageKind;
  purpose: string;
  /** Exact text that must appear in the privacy policy table, per language. */
  policyMarker: { fr: string; en: string };
}

export const STORAGE_INVENTORY: readonly StorageItem[] = [
  {
    key: 'CognitoIdentityServiceProvider.*',
    store: 'localStorage',
    purpose: 'Amplify Auth session tokens (written by the library, never by our code)',
    policyMarker: {
      fr: 'Jetons de session (Amazon Cognito)',
      en: 'Session tokens (Amazon Cognito)',
    },
  },
  {
    key: LANG_STORAGE_KEY,
    store: 'localStorage',
    purpose: 'chosen interface language',
    policyMarker: { fr: '`truffe.lang`', en: '`truffe.lang`' },
  },
  {
    key: 'truffe.draft.*',
    store: 'sessionStorage',
    purpose: 'form drafts, never the password',
    policyMarker: { fr: '`truffe.draft.*`', en: '`truffe.draft.*`' },
  },
  {
    key: 'service-worker caches (Workbox precache and runtime caches)',
    store: 'cache',
    purpose: 'offline and faster app shell',
    policyMarker: {
      fr: "Caches de l'application (service worker)",
      en: 'App caches (service worker)',
    },
  },
];
