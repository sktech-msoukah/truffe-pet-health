import { useId, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_LANGS, currentLang, setLanguage, type SupportedLang } from '../i18n/index.ts';

/**
 * Language switcher (T058, PLT-03, PFR-020, FR-033): a labelled group of toggle
 * buttons (`aria-pressed`), each language named in its own language with a `lang`
 * attribute, and a polite live region announcing the change in the new language.
 * Native buttons: Tab to reach, Enter/Space to activate.
 */
export function LanguageSwitcher(): ReactElement {
  const { t, i18n } = useTranslation();
  const labelId = useId();
  const [announcement, setAnnouncement] = useState('');
  const active = currentLang(i18n);

  const choose = async (lang: SupportedLang): Promise<void> => {
    if (lang === active) return;
    await setLanguage(lang, i18n);
    setAnnouncement(
      i18n.t('language.changed', {
        lng: lang,
        language: i18n.t(`language.${lang}`, { lng: lang }),
      }),
    );
  };

  return (
    <div className="language-switcher">
      <span id={labelId} className="language-switcher__label">
        {t('language.switcherLabel')}
      </span>
      <div role="group" aria-labelledby={labelId} className="language-switcher__options">
        {SUPPORTED_LANGS.map((lang) => (
          <button
            key={lang}
            type="button"
            lang={lang}
            aria-pressed={lang === active}
            className="language-switcher__option"
            onClick={() => {
              void choose(lang);
            }}
          >
            {t(`language.${lang}`, { lng: lang })}
          </button>
        ))}
      </div>
      <p role="status" aria-live="polite" aria-atomic="true" className="visually-hidden">
        {announcement}
      </p>
    </div>
  );
}
