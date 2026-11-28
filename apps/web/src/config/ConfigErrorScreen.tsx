// Bilingual "configuration unavailable" screen [PLT-03] [PFR-020] (PLT-03 scenario 5).
// Rendered before i18next is initialised, so it reads the shared catalogues directly
// (FR or EN from navigator.languages, FR by default).
import { matchSupportedLang, resources, type SupportedLang } from '@truffe-pet-health/shared/i18n';
import { type ReactElement, useEffect, useRef } from 'react';

/** Picks the boot language from the browser preferences (fallback `fr`). */
export function detectBootLang(
  nav: Pick<Navigator, 'languages' | 'language'> | undefined = globalThis.navigator,
): SupportedLang {
  if (!nav) return matchSupportedLang([]);
  const tags = nav.languages.length > 0 ? nav.languages : [nav.language];
  return matchSupportedLang(tags);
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
