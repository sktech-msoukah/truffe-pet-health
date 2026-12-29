// Footer on every layout [US-012] [FR-028] [FR-031]: legal links (44 px targets) and the DISC-1 text.
import { type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Disc1Footer } from '../components/ui/index.ts';

export const FOOTER_LINKS = [
  ['terms', 'terms'],
  ['privacy', 'privacy'],
  ['ai-disclaimer', 'aiDisclaimer'],
  ['legal-notice', 'legalNotice'],
  ['accessibility', 'accessibility'],
] as const;

export function Footer({ feedback }: { feedback?: ReactNode } = {}): ReactElement {
  const { t } = useTranslation(['legal', 'common', 'rules']);
  return (
    <footer className="shell-footer">
      <Disc1Footer label={t('legal:disc1Footer.label')}>{t('legal:disc1')}</Disc1Footer>
      <nav aria-label={t('legal:footer.label')} className="shell-footer__nav">
        <ul>
          {FOOTER_LINKS.map(([slug, key]) => (
            <li key={slug}>
              <Link to={`/legal/${slug}`} className="shell-footer__link">
                {t(`legal:footer.${key}`)}
              </Link>
            </li>
          ))}
          <li>
            <Link to="/rules" className="shell-footer__link">
              {t('rules:public.title')}
            </Link>
          </li>
          {feedback ? <li>{feedback}</li> : null}
        </ul>
      </nav>
      <p>
        {t('common:app.name')} · {t('common:app.tagline')}
      </p>
    </footer>
  );
}
