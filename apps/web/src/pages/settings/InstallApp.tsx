// Install entry [US-016] [FR-038] [CL-15]: native prompt where supported, iOS manual steps otherwise.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/index.ts';
import { promptInstall, useInstallMode } from '../../pwa/install.ts';

export function InstallApp(): ReactElement {
  const { t } = useTranslation(['settings', 'pwa']);
  const mode = useInstallMode();
  return (
    <section aria-labelledby="install-title" className="settings-section">
      <h2 id="install-title">{t('settings:install.title')}</h2>
      <p>{t('pwa:install.body')}</p>
      {mode === 'prompt' ? (
        <Button onClick={() => void promptInstall()}>{t('pwa:install.button')}</Button>
      ) : null}
      {mode === 'ios' ? <p>{t('pwa:install.ios')}</p> : null}
      {mode === 'installed' ? <p role="status">{t('pwa:install.installed')}</p> : null}
      {mode === 'unavailable' ? <p>{t('pwa:install.unavailable')}</p> : null}
    </section>
  );
}
