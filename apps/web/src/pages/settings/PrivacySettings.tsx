// Privacy and data settings [US-010] [US-011] [FR-020] [FR-023] [NFR-022]: export, legal documents, delete.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { DeleteAccount } from './DeleteAccount.tsx';
import { ExportSection } from './ExportSection.tsx';

export function PrivacySettings(): ReactElement {
  const { t } = useTranslation(['account', 'legal']);
  return (
    <section className="settings-page" aria-labelledby="privacy-title">
      <h1 id="privacy-title">{t('account:privacy.title')}</h1>
      <ExportSection />
      <section aria-labelledby="legal-docs-title" className="settings-section">
        <h2 id="legal-docs-title">{t('account:privacy.legalTitle')}</h2>
        <p>{t('account:privacy.legalIntro')}</p>
        <ul>
          <li>
            <Link to="/legal/terms">
              {t('account:privacy.legalOpen', { title: t('legal:pages.terms.title') })}
            </Link>
          </li>
          <li>
            <Link to="/legal/privacy">
              {t('account:privacy.legalOpen', { title: t('legal:pages.privacy.title') })}
            </Link>
          </li>
        </ul>
      </section>
      <DeleteAccount />
    </section>
  );
}
