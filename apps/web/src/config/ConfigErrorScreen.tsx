// Bilingual "configuration unavailable" screen [PLT-03] [PFR-020] (PLT-03 scenario 5).
// Rendered before i18next is initialised, so it reads the shared catalogues directly.
// Its language follows the same FR-033 rule as the app (stored `truffe.lang` choice →
// browser languages → `fr`), through `detectLanguage()`, which never initialises i18next.
import enCommon from '@truffe-pet-health/shared/i18n/en/common.json';
import frCommon from '@truffe-pet-health/shared/i18n/fr/common.json';
import { type SupportedLang } from '@truffe-pet-health/shared/i18n/langs';

// Only `common` (already in the entry chunk): the whole catalogue is not loaded before the config is valid.
const resources = { fr: { common: frCommon }, en: { common: enCommon } } as const;
import { type ReactElement, useEffect, useRef } from 'react';
import { detectLanguage, type DetectionEnv } from '../i18n/index.ts';

/**
 * Picks the boot language (FR-033): stored choice, then the browser languages
 * (only unsupported languages give `en`), then `fr` when none is exposed.
 */
export function detectBootLang(env: DetectionEnv = {}): SupportedLang {
  return detectLanguage(env);
}

export interface ConfigErrorScreenProps {
  lang: SupportedLang;
  onRetry: () => void;
}

export function ConfigErrorScreen({ lang, onRetry }: ConfigErrorScreenProps): ReactElement {
  const messages = resources[lang].common.configError;
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.documentElement.lang = lang;
    headingRef.current?.focus();
  }, [lang]);

  return (
    <main lang={lang}>
      <div role="alert" aria-labelledby="config-error-title">
        <h1 id="config-error-title" ref={headingRef} tabIndex={-1}>
          {messages.title}
        </h1>
        <p>{messages.body}</p>
      </div>
      <button type="button" onClick={onRetry}>
        {messages.retry}
      </button>
    </main>
  );
}
