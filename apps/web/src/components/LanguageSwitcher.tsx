import { useId, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_LANGS, currentLang, setLanguage, type SupportedLang } from '../i18n/index.ts';

/**
 * Language switcher (T058, PLT-03, PFR-020, FR-033): a labelled group of toggle
 * buttons (`aria-pressed`), each language named in its own language with a `lang`
 * attribute, and a polite live region announcing the change in the new language.
 * Native buttons: Tab to reach, Enter/Space to activate.
 */
export interface LanguageSwitcherProps {
  /**
   * Signed-in users: saves the choice on the account. The UI switches first (optimistic);
   * when saving fails the previous language is restored and an error is announced.
   */
  persist?: (lang: SupportedLang) => Promise<void>;
}

export function LanguageSwitcher({ persist }: LanguageSwitcherProps = {}): ReactElement {
  const { t, i18n } = useTranslation();
  const labelId = useId();
  const [announcement, setAnnouncement] = useState('');
  const [failed, setFailed] = useState(false);
  const active = currentLang(i18n);

  const choose = async (lang: SupportedLang): Promise<void> => {
    if (lang === active) return;
    setFailed(false);
    await setLanguage(lang, i18n);
    if (persist) {
      try {
        await persist(lang);
      } catch {
        await setLanguage(active, i18n);
        setFailed(true);
        setAnnouncement('');
        return;
      }
    }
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
      {failed ? (
        <p role="alert" className="language-switcher__error">
          {t('language.saveFailed')}
        </p>
      ) : null}
    </div>
  );
}
