import { describe, expect, it } from 'vitest';

import { ERROR_CODES } from '../errors.ts';
import {
  checkCatalogues,
  extractPlaceholders,
  flattenCatalogue,
  type I18nIssueKind,
} from './check.ts';
import {
  DEFAULT_LANG,
  NAMESPACES,
  SUPPORTED_LANGS,
  isSupportedLang,
  matchSupportedLang,
  resolveVisitorLang,
  LANG_STORAGE_KEY,
  resources,
} from './index.ts';

const OPTIONS = { reference: 'fr', expectedLangs: ['fr', 'en'] } as const;

function kinds(catalogues: Parameters<typeof checkCatalogues>[0]): I18nIssueKind[] {
  return checkCatalogues(catalogues, OPTIONS).map((issue) => issue.kind);
}

describe('i18n catalogues', () => {
  it('[PFR-021] [PLT-03] shipped FR/EN catalogues pass the completeness check', () => {
    expect(
      checkCatalogues(resources, { reference: DEFAULT_LANG, expectedLangs: SUPPORTED_LANGS }),
    ).toEqual([]);
  });

  it('[PFR-020] [PLT-03] exposes fr (default) and en with the common namespace', () => {
    expect(SUPPORTED_LANGS).toEqual(['fr', 'en']);
    expect(DEFAULT_LANG).toBe('fr');
    expect(NAMESPACES).toEqual([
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
    ]);
    expect(resources.fr.common.skipLink).toBe('Aller au contenu principal');
    expect(resources.en.common.skipLink).toBe('Skip to main content');
  });

  it('[PFR-020] [PLT-03] French copy uses a non-breaking space before colons', () => {
    const flat = flattenCatalogue(resources.fr.common);
    for (const [key, value] of flat) {
      expect(String(value), key).not.toMatch(/ [:;!?]/);
    }
    expect(resources.fr.common.language.changed).toContain(' :');
  });
});

describe('language matching', () => {
  it('[PFR-020] [PLT-03] picks fr for French browsers and en for English ones', () => {
    expect(matchSupportedLang(['fr-BE', 'en'])).toBe('fr');
    expect(matchSupportedLang(['en-GB', 'fr'])).toBe('en');
    expect(matchSupportedLang(['EN_us'])).toBe('en');
  });

  it('[PFR-020] [PLT-03] [FR-033] gives en when only unsupported languages are exposed', () => {
    expect(matchSupportedLang(['de-DE', 'it'])).toBe('en');
    expect(matchSupportedLang(['es'])).toBe('en');
    expect(matchSupportedLang(['de-DE', 'fr-CH', 'en'])).toBe('fr');
  });

  it('[PFR-020] [PLT-03] [FR-033] gives fr only when no language is exposed', () => {
    expect(matchSupportedLang([])).toBe('fr');
    expect(matchSupportedLang(['', '  '])).toBe('fr');
  });

  it('[PFR-020] [PLT-03] [FR-033] resolveVisitorLang: a valid stored choice wins over the browser', () => {
    expect(resolveVisitorLang('fr', ['en-GB'])).toBe('fr');
    expect(resolveVisitorLang('en', [])).toBe('en');
    expect(resolveVisitorLang('de', ['de-DE'])).toBe('en');
    expect(resolveVisitorLang(null, ['fr-BE'])).toBe('fr');
    expect(resolveVisitorLang(undefined, [])).toBe('fr');
    expect(LANG_STORAGE_KEY).toBe('truffe.lang');
  });

  it('[PFR-020] isSupportedLang accepts only supported codes', () => {
    expect(isSupportedLang('fr')).toBe(true);
    expect(isSupportedLang('en')).toBe(true);
    expect(isSupportedLang('de')).toBe(false);
    expect(isSupportedLang(42)).toBe(false);
  });
});

describe('extractPlaceholders', () => {
  it('[PFR-021] lists arguments, formatted arguments, plural/select and tags', () => {
    expect(extractPlaceholders('Hello')).toEqual([]);
    expect(
      extractPlaceholders('{name} has {count, plural, one {# pet} other {# pets of {owner}}}'),
    ).toEqual(['{count}', '{name}', '{owner}']);
    expect(
      extractPlaceholders('{d, date, short} {t, time} {n, number} {g, select, f {a} other {b}}'),
    ).toEqual(['{d}', '{g}', '{n}', '{t}']);
    expect(extractPlaceholders('Read <link>the terms</link>')).toEqual(['<link>']);
  });

  it('[PFR-021] throws on invalid ICU syntax', () => {
    expect(() => extractPlaceholders('Hello {name')).toThrow();
  });
});

describe('checkCatalogues', () => {
  it('[PFR-021] detects drift: missing and extra keys', () => {
    const issues = checkCatalogues(
      {
        fr: { common: { a: 'A', nested: { b: 'B' } } },
        en: { common: { a: 'A', nested: { c: 'C' } } },
      },
      OPTIONS,
    );
    expect(issues.map((i) => [i.kind, i.lang, i.key])).toEqual([
      ['missing-key', 'en', 'nested.b'],
      ['extra-key', 'en', 'nested.c'],
    ]);
  });

  it('[PFR-021] detects drift: a key that is a string in one language and an object in the other', () => {
    expect(kinds({ fr: { common: { a: 'A' } }, en: { common: { a: { b: 'B' } } } })).toEqual([
      'missing-key',
      'extra-key',
    ]);
  });

  it('[PFR-021] detects missing and extra namespaces', () => {
    const issues = checkCatalogues(
      {
        fr: { common: { a: 'A' }, auth: { b: 'B' } },
        en: { common: { a: 'A' }, pets: { c: 'C' } },
      },
      OPTIONS,
    );
    expect(issues.map((i) => [i.kind, i.namespace])).toEqual([
      ['missing-namespace', 'auth'],
      ['extra-namespace', 'pets'],
    ]);
  });

  it('[PFR-021] detects empty and whitespace-only values in any language', () => {
    const issues = checkCatalogues(
      { fr: { common: { a: '', b: 'B' } }, en: { common: { a: 'A', b: '  ' } } },
      OPTIONS,
    );
    expect(issues.map((i) => [i.kind, i.lang, i.key])).toEqual([
      ['empty-value', 'fr', 'a'],
      ['empty-value', 'en', 'b'],
    ]);
  });

  it('[PFR-021] rejects non-string values and non-object catalogues', () => {
    expect(
      kinds({
        fr: { common: { a: 1, b: ['x'], c: null } },
        en: { common: { a: 'A', b: 'B', c: 'C' } },
      }),
    ).toEqual(['invalid-value', 'invalid-value', 'invalid-value']);
    expect(kinds({ fr: { common: { a: 'A' } }, en: { common: 'oops' } })).toEqual([
      'invalid-catalogue',
    ]);
  });

  it('[PFR-021] detects placeholder mismatches (renamed, missing, extra, tags)', () => {
    const issues = checkCatalogues(
      {
        fr: {
          common: {
            renamed: 'Bonjour {name}',
            dropped: '{count} animaux',
            tag: 'Lire <b>ceci</b>',
            ok: '{x}',
          },
        },
        en: { common: { renamed: 'Hello {nom}', dropped: 'pets', tag: 'Read this', ok: '{x}' } },
      },
      OPTIONS,
    );
    expect(issues.map((i) => [i.kind, i.key])).toEqual([
      ['placeholder-mismatch', 'renamed'],
      ['placeholder-mismatch', 'dropped'],
      ['placeholder-mismatch', 'tag'],
    ]);
    expect(issues[0]?.message).toContain('{nom}');
    expect(issues[1]?.message).toContain('(none)');
  });

  it('[PFR-021] accepts different plural branches when the arguments are the same', () => {
    expect(
      kinds({
        fr: {
          common: { pets: '{count, plural, one {# animal} many {# d’animaux} other {# animaux}}' },
        },
        en: { common: { pets: '{count, plural, one {# pet} other {# pets}}' } },
      }),
    ).toEqual([]);
  });

  it('[PFR-021] reports invalid ICU syntax', () => {
    expect(
      kinds({ fr: { common: { a: 'Bonjour {name' } }, en: { common: { a: 'Hello {name}' } } }),
    ).toEqual(['syntax-error']);
  });

  it('[PFR-021] reports missing and unexpected languages', () => {
    expect(kinds({ fr: { common: { a: 'A' } } })).toEqual(['missing-language']);
    expect(
      kinds({ fr: { common: { a: 'A' } }, en: { common: { a: 'A' } }, de: { common: { a: 'A' } } }),
    ).toEqual(['unexpected-language']);
    expect(kinds({ en: { common: { a: 'A' } } })).toEqual(['missing-language']);
    expect(
      checkCatalogues({ en: { common: { a: 'A' } } }, { reference: 'fr' }).map((i) => i.kind),
    ).toEqual(['missing-language']);
  });
});

/** Message key (`errors.<key>`) of each error code, as used by the contracts. */
const ERROR_KEYS: Record<(typeof ERROR_CODES)[number], string> = {
  VALIDATION_FAILED: 'validation',
  UNAUTHORIZED: 'unauthorized',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'notFound',
  METHOD_NOT_ALLOWED: 'methodNotAllowed',
  VERSION_CONFLICT: 'versionConflict',
  TERMS_ACCEPTANCE_REQUIRED: 'termsAcceptanceRequired',
  RATE_LIMITED: 'rateLimited',
  INVALID_CURSOR: 'invalidCursor',
  PAYLOAD_TOO_LARGE: 'payloadTooLarge',
  UNSUPPORTED_MEDIA_TYPE: 'unsupportedMediaType',
  SERVICE_UNAVAILABLE: 'serviceUnavailable',
  INTERNAL_ERROR: 'internal',
  INVALID_CREDENTIALS: 'invalidCredentials',
  MFA_NOT_ENABLED: 'mfaNotEnabled',
  EMAIL_DELIVERY_UNAVAILABLE: 'emailDeliveryUnavailable',
  MFA_ALREADY_ENABLED: 'mfaAlreadyEnabled',
  INVALID_VERIFICATION_CODE: 'invalidVerificationCode',
  EXPORT_NOT_READY: 'exportNotReady',
  EXPORT_EXPIRED: 'exportExpired',
  ACCOUNT_STATE_CONFLICT: 'accountStateConflict',
  STAFF_MFA_REQUIRED: 'staffMfaRequired',
  LIMIT_REACHED: 'limitReached',
  RESOURCE_READ_ONLY: 'resourceReadOnly',
  ACKNOWLEDGEMENT_REQUIRED: 'acknowledgementRequired',
};

describe('001 catalogues', () => {
  const langs = ['fr', 'en'] as const;
  const emailTemplates = [
    'verification',
    'resend',
    'resetCode',
    'attributeVerification',
    'signUpAttempt',
    'passwordResetDone',
    'passwordChanged',
    'mfaEnabled',
    'mfaDisabled',
  ] as const;
  const codeTemplates = ['verification', 'resend', 'resetCode', 'attributeVerification'] as const;

  it('[FR-032] [NFR-023] every namespace exists in both languages and is checked', () => {
    for (const lang of langs) {
      expect(Object.keys(resources[lang]).sort()).toEqual([...NAMESPACES].sort());
    }
    expect(
      checkCatalogues(resources, { reference: DEFAULT_LANG, expectedLangs: SUPPORTED_LANGS }),
    ).toEqual([]);
  });

  it('[FR-032] [NFR-023] fails on an ICU argument mismatch between FR and EN in the new namespaces', () => {
    const fr = structuredClone(resources.fr);
    const en = structuredClone(resources.en);
    en.email.verification.body = 'Your code is {otp}';
    en.errors.field.tooLong = 'Too long';
    const issues = checkCatalogues({ fr, en }, OPTIONS);
    expect(issues.map((i) => `${i.kind}:${i.namespace}:${i.key}`).sort()).toEqual([
      'placeholder-mismatch:email:verification.body',
      'placeholder-mismatch:errors:field.tooLong',
    ]);
  });

  it('[FR-032] every error code of contracts 000 and 001 has a message in both languages', () => {
    for (const lang of langs) {
      const flat = flattenCatalogue(resources[lang].errors);
      for (const code of ERROR_CODES) {
        const key = ERROR_KEYS[code];
        expect(key, `ERROR_KEYS has ${code}`).toBeDefined();
        expect(flat.has(key), `${lang} errors.${key}`).toBe(true);
      }
      for (const key of ['sessionExpired', 'tooManyAttempts', 'petVersionConflict']) {
        expect(flat.has(key), `${lang} errors.${key}`).toBe(true);
      }
    }
  });

  it('[FR-034] [FR-004] [FR-009] email templates exist with subjects of at most 140 characters', () => {
    for (const lang of langs) {
      for (const name of emailTemplates) {
        const template = resources[lang].email[name];
        expect(template.subject.length, `${lang} ${name}`).toBeGreaterThan(0);
        expect(template.subject.length, `${lang} ${name}`).toBeLessThanOrEqual(140);
        expect(template.body.length).toBeGreaterThan(0);
      }
    }
  });

  it('[FR-004] [FR-009] Cognito code templates carry {code} exactly once in both languages', () => {
    for (const lang of langs) {
      for (const name of codeTemplates) {
        const { body } = resources[lang].email[name];
        expect(extractPlaceholders(body), `${lang} ${name}`).toEqual(['{code}']);
        expect(body.split('{code}').length - 1, `${lang} ${name}`).toBe(1);
      }
    }
  });

  it('[FR-036] reference keys follow reference.<domain>.<code> and cover languages and statuses', () => {
    for (const lang of langs) {
      const flat = flattenCatalogue(resources[lang].reference);
      for (const key of flat.keys()) expect(key, key).toMatch(/^[a-z][A-Za-z0-9]*\.[A-Za-z0-9]+$/);
      expect(flat.get('language.fr')).toBe('Français');
      expect(flat.get('language.en')).toBe('English');
      expect(flat.has('accountStatus.active')).toBe(true);
    }
  });

  it('[FR-032] French copy of every namespace uses non-breaking spaces before : ; ! ?', () => {
    for (const [namespace, tree] of Object.entries(resources.fr)) {
      for (const [key, value] of flattenCatalogue(tree)) {
        expect(String(value), `${namespace}.${key}`).not.toMatch(/ [:;!?]/);
      }
    }
  });

  it('[US-001] [US-017] key sentences match the user stories', () => {
    expect(resources.fr.auth.verify.title).toBe('Vérifiez votre e-mail');
    expect(resources.en.errors.field.emailInvalid).toBe('Enter a valid email address');
    expect(resources.en.errors.invalidCredentials).toBe('Email or password incorrect.');
    expect(resources.en.pwa.offline.submit).toBe('You are offline, try again when connected');
    expect(resources.en.pwa.update.available).toBe('A new version is available, reload');
    expect(resources.en.errors.emailDeliveryUnavailable).toBe(
      'We cannot send the email right now, try again later.',
    );
  });
});
