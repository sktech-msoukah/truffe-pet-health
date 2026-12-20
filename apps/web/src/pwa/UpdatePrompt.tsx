// Update prompt [FR-041] (T017, CL-14): "A new version is available, reload".
// Drafts are flushed before the reload; when sensitive fields (never stored) hold input,
// the user confirms first.
import { useEffect, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { flushAllDrafts, hasDirtyExcludedFields, hasDirtyForms } from '../forms/dirty-registry.ts';
import { Banner, Button } from '../components/ui/index.ts';
import { isUpdatePending, onNeedRefresh, updateServiceWorker } from './register-sw.ts';

export function UpdatePrompt(): ReactElement | null {
  const { t } = useTranslation('pwa');
  const [pending, setPending] = useState(isUpdatePending());
  const [dismissed, setDismissed] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(
    () =>
      onNeedRefresh(() => {
        setPending(true);
        setDismissed(false);
      }),
    [],
  );

  if (!pending || dismissed) return null;

  const reload = (): void => {
    flushAllDrafts();
    void updateServiceWorker();
  };
  const onReload = (): void => {
    if (hasDirtyExcludedFields()) setConfirming(true);
    else reload();
  };
  const later = (): void => {
    setDismissed(true);
    setConfirming(false);
  };

  if (confirming) {
    return (
      <Banner
        tone="warning"
        role="alert"
        label={t('update.available')}
        action={
          <>
            <Button onClick={reload}>{t('update.confirm')}</Button>
            <Button
              variant="secondary"
              onClick={() => {
                setConfirming(false);
              }}
            >
              {t('update.cancel')}
            </Button>
          </>
        }
      >
        {t('update.confirmExcluded')}
      </Banner>
    );
  }

  return (
    <Banner
      label={t('update.available')}
      action={
        <>
          <Button onClick={onReload}>{t('update.reload')}</Button>
          <Button variant="secondary" onClick={later}>
            {t('update.later')}
          </Button>
        </>
      }
    >
      {t('update.available')}
      {hasDirtyForms() ? ` ${t('update.draftRestored')}` : ''}
    </Banner>
  );
}
