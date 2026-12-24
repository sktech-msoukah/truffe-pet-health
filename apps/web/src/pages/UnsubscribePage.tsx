// Public one-click unsubscribe [US-037] [FR-103]: the signed token is in the URL fragment (`#t=`), so it never
// reaches a server log or a Referer; the page posts it once on load. No bearer, no storage.
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUnsubscribeEmails } from '../api/notifications.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import { Alert, Button } from '../components/ui/index.ts';

/** Wait before the automatic POST, in ms. */
export const UNSUBSCRIBE_DELAY_MS = 1000;

/** Reads `t` from `#t=<token>`; null when absent. */
export function readUnsubscribeToken(hash: string): string | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const token = new URLSearchParams(raw).get('t');
  return token && token.length > 0 ? token : null;
}

export function UnsubscribePage(): ReactElement {
  const { t } = useTranslation('notifications');
  const { mutate, isPending, isSuccess, isError } = useUnsubscribeEmails();
  const [token] = useState(() => readUnsubscribeToken(window.location.hash));
  const started = useRef(false);

  // [S-9] The token leaves the address bar and the history entry as soon as it is read (path and query kept).
  useEffect(() => {
    if (window.location.hash === '') return;
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname + window.location.search,
    );
  }, []);

  // [S-9] Residual risk: a link scanner that runs JavaScript in a visible tab can still trigger the POST (the spec
  // wants the POST on arrival). A short delay and a visible-tab guard filter out most prefetchers and hidden renders.
  useEffect(() => {
    if (token === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fire = (): void => {
      if (started.current) return;
      started.current = true;
      mutate(token);
    };
    const arm = (): void => {
      if (started.current || timer !== undefined) return;
      if (document.visibilityState !== 'visible') return;
      timer = setTimeout(() => {
        timer = undefined;
        if (document.visibilityState === 'visible') fire();
      }, UNSUBSCRIBE_DELAY_MS);
    };
    const onVisibility = (): void => {
      if (document.visibilityState !== 'visible' && timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      arm();
    };
    document.addEventListener('visibilitychange', onVisibility);
    arm();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [token, mutate]);

  return (
    <section className="page">
      <PageHeading>{t('unsubscribe.title')}</PageHeading>
      <div aria-live="polite">
        {token !== null && (isPending || (!isSuccess && !isError)) ? (
          <p role="status">{t('unsubscribe.working')}</p>
        ) : null}
        {isSuccess ? <Alert tone="success">{t('unsubscribe.success')}</Alert> : null}
        {token === null ? <Alert tone="danger">{t('unsubscribe.invalid')}</Alert> : null}
        {isError ? <Alert tone="danger">{t('unsubscribe.failed')}</Alert> : null}
      </div>
      <p className="page-actions">
        {isError && token !== null ? (
          <Button variant="secondary" onClick={() => mutate(token)}>
            {t('unsubscribe.retry')}
          </Button>
        ) : null}
        <Link to="/app/settings/notifications">{t('unsubscribe.manage')}</Link>{' '}
        <Link to="/">{t('unsubscribe.home')}</Link>
      </p>
    </section>
  );
}
