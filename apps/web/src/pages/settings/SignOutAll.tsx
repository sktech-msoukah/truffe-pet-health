// Sign out / sign out of all devices [US-005] [FR-010] [CL-17] [NFR-022]: confirmation dialog,
// `POST /v1/me/sign-out-all`, then the local sign-out.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button } from '../../components/ui/index.ts';
import { useAuth } from '../../auth/AuthProvider.tsx';
import { signOutLocal } from '../../auth/session.ts';
import { signOutAllDevices } from './api.ts';

export function SignOutAll(): ReactElement {
  const { t } = useTranslation(['settings', 'auth']);
  const { signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) cancel.current?.focus();
  }, [open]);

  function close(): void {
    setOpen(false);
    opener.current?.focus();
  }

  async function confirm(): Promise<void> {
    setPending(true);
    setFailed(false);
    try {
      await signOutAllDevices();
      await signOutLocal();
      await signOut().catch(() => undefined);
    } catch {
      setFailed(true);
      setPending(false);
    }
  }

  // Escape closes; Tab stays inside the dialog.
  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab' && dialog.current) {
      const items = Array.from(dialog.current.querySelectorAll<HTMLElement>('button:not([disabled])'));
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  }

  return (
    <section aria-labelledby="devices-title" className="settings-section">
      <h2 id="devices-title">{t('settings:signOutAll.title')}</h2>
      <p>{t('settings:signOutAll.body')}</p>
      <Button variant="secondary" onClick={() => void signOut()}>
        {t('settings:account.signOut')}
      </Button>
      <Button ref={opener} variant="danger" onClick={() => setOpen(true)}>
        {t('settings:signOutAll.button')}
      </Button>
      {failed && !open ? <Alert tone="danger">{t('settings:signOutAll.failed')}</Alert> : null}
      {open ? (
        // Modal focus trap + Escape handled at the dialog container.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <div
          ref={dialog}
          role="dialog"
          aria-modal="true"
          aria-labelledby="signout-all-title"
          aria-describedby="signout-all-body"
          className="ui-dialog"
          onKeyDown={onKeyDown}
        >
          <h3 id="signout-all-title">{t('settings:signOutAll.confirmTitle')}</h3>
          <p id="signout-all-body">{t('settings:signOutAll.confirmBody')}</p>
          {failed ? <Alert tone="danger">{t('settings:signOutAll.failed')}</Alert> : null}
          <Button variant="danger" loading={pending} loadingLabel={t('auth:signOut.inProgress')} onClick={() => void confirm()}>
            {t('settings:signOutAll.confirm')}
          </Button>
          <Button ref={cancel} variant="ghost" onClick={close}>
            {t('settings:signOutAll.cancel')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
