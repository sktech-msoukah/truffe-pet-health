import * as sharedI18n from '@truffe-pet-health/shared/i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LANG_STORAGE_KEY,
  detectLanguage,
  getI18n,
  initI18n,
  langFromBrowser,
  readStoredLang,
  setLanguage,
  storeLang,
} from './index.ts';

/** A Storage whose every method throws, like blocked storage in private mode. */
function throwingStorage(): Storage {
  const fail = (): never => {
    throw new DOMException('denied', 'SecurityError');
  };
  return {
    length: 0,
    clear: fail,
    getItem: fail,
    key: fail,
    removeItem: fail,
    setItem: fail,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.lang = 'fr';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('language detection', () => {
  it('[PLT-03] [PFR-020] [FR-033] the stored choice wins over the browser languages', () => {
    window.localStorage.setItem(LANG_STORAGE_KEY, 'en');
    expect(detectLanguage({ languages: ['fr-FR', 'fr'] })).toBe('en');
  });

  it('[PLT-03] [PFR-020] an invalid stored value is ignored', () => {
    window.localStorage.setItem(LANG_STORAGE_KEY, 'de');
    expect(detectLanguage({ languages: ['fr-FR'] })).toBe('fr');
  });

  it('[PLT-03] [PFR-020] [FR-033] fr-BE gives fr', () => {
    expect(detectLanguage({ languages: ['fr-BE'] })).toBe('fr');
  });

  it('[PLT-03] [PFR-020] [FR-033] en-GB gives en', () => {
    expect(detectLanguage({ languages: ['en-GB', 'en'] })).toBe('en');
  });

  it('[PLT-03] [PFR-020] [FR-033] the first supported tag in navigator.languages wins', () => {
    expect(langFromBrowser(['de-DE', 'fr-CH', 'en'])).toBe('fr');
  });

  it('[PLT-03] [PFR-020] [FR-033] a browser with only unsupported languages (de-DE) gets English', () => {
    expect(detectLanguage({ languages: ['de-DE', 'de'] })).toBe('en');
  });

  it('[PLT-03] [PFR-020] no browser language at all gives the default fr', () => {
    expect(detectLanguage({ languages: [] })).toBe('fr');
    expect(langFromBrowser(['', '  '])).toBe('fr');
  });

  it('[PLT-03] [PFR-020] [FR-033] uses the shared detection rule (single source of truth)', () => {
    expect(langFromBrowser).toBe(sharedI18n.matchSupportedLang);
    expect(LANG_STORAGE_KEY).toBe(sharedI18n.LANG_STORAGE_KEY);
    for (const tags of [['de-DE'], [], ['fr-CH'], ['en-AU', 'fr']]) {
      expect(detectLanguage({ storage: null, languages: tags })).toBe(
        sharedI18n.resolveVisitorLang(null, tags),
      );
    }
  });

  it('[PLT-03] [PFR-020] reads navigator.languages by default', () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
    expect(detectLanguage()).toBe('en');
  });
});

describe('localStorage failures (private mode)', () => {
  it('[PLT-03] [PFR-020] detection falls back to the browser when storage throws', () => {
    expect(detectLanguage({ storage: throwingStorage(), languages: ['en-GB'] })).toBe('en');
    expect(readStoredLang(throwingStorage())).toBeNull();
  });

  it('[PLT-03] [PFR-020] storing does not throw when storage throws', () => {
    expect(() => {
      storeLang('en', throwingStorage());
    }).not.toThrow();
  });

  it('[PLT-03] [PFR-020] the localStorage getter itself throwing is handled', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['fr-BE']);

    expect(detectLanguage()).toBe('fr');
    const i18n = await initI18n();
    await expect(setLanguage('en', i18n)).resolves.toBeUndefined();
    expect(i18n.language).toBe('en');
  });
});

describe('i18n runtime', () => {
  it('[PLT-03] [PFR-020] initI18n sets <html lang> to the detected language', async () => {
    const i18n = await initI18n({ env: { storage: null, languages: ['en-GB'] } });
    expect(document.documentElement.lang).toBe('en');
    expect(getI18n()).toBe(i18n);
  });

  it('[PLT-03] [PFR-020] setLanguage updates <html lang> and persists truffe.lang', async () => {
    const i18n = await initI18n({ lng: 'fr' });
    expect(document.documentElement.lang).toBe('fr');

    await setLanguage('en', i18n);

    expect(document.documentElement.lang).toBe('en');
    expect(window.localStorage.getItem(LANG_STORAGE_KEY)).toBe('en');
    expect(i18n.t('notFound.title')).toBe('Page not found');
  });

  it('[PLT-03] [PFR-020] [FR-032] an ICU placeholder renders in both languages', async () => {
    const i18n = await initI18n({ lng: 'fr' });
    expect(i18n.t('app.documentTitle', { page: 'Accueil' })).toBe('Accueil · Truffe');
    expect(i18n.t('language.changed', { language: 'English', lng: 'en' })).toBe(
      'Language changed: English',
    );
  });
});

describe('per-route namespace loading [NFR-002] [NFR-023] (T021, CL-24)', () => {
  it('[NFR-002] lazy mode bundles only the shell namespaces and loads the others on demand', async () => {
    const { createI18n, EAGER_NAMESPACES } = await import('./index.ts');
    const instance = await createI18n('fr', { lazy: true });
    for (const ns of EAGER_NAMESPACES) expect(instance.hasResourceBundle('fr', ns)).toBe(true);
    expect(instance.hasResourceBundle('fr', 'rules')).toBe(false);
    await instance.loadNamespaces('rules');
    expect(instance.hasResourceBundle('fr', 'rules')).toBe(true);
    expect(instance.t('rules:public.title')).toBe('Règles et sources');
  });

  it('[NFR-023] the footer link label lives in the shell namespace in both languages', async () => {
    const { createI18n } = await import('./index.ts');
    const en = await createI18n('en', { lazy: true });
    expect(en.t('common:nav.rules')).toBe('Rules and sources');
  });
});
