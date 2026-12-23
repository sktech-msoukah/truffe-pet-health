// Settings hub [US-008] [FR-016] [NFR-022]: entry page linking to every settings section.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

const SECTIONS = [
  { to: '/app/settings/profile', key: 'hub.profile' },
  { to: '/app/settings/notifications', key: 'hub.notifications' },
  { to: '/app/settings/security', key: 'hub.security' },
  { to: '/app/settings/privacy', key: 'hub.privacy' },
] as const;

export function SettingsHub(): ReactElement {
  const { t } = useTranslation('account');
  return (
    <section className="settings-page" aria-labelledby="hub-title">
      <h1 id="hub-title">{t('hub.title')}</h1>
      <p>{t('hub.intro')}</p>
      <nav aria-label={t('hub.nav')}>
        <ul className="settings-hub">
          {SECTIONS.map(({ to, key }) => (
            <li key={to}>
              <Link to={to}>{t(key)}</Link>
            </li>
          ))}
        </ul>
      </nav>
    </section>
  );
}
