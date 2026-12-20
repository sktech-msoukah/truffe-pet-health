// Sign out / sign out of all devices [US-005] [FR-010] [CL-17] [NFR-022]: native modal <dialog>
// confirmation, `POST /v1/me/sign-out-all`, then one local sign-out.
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type SyntheticEvent,
  type ReactElement,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button } from '../../components/ui/index.ts';
import { useAuth } from '../../auth/AuthProvider.tsx';
import { signOutAllDevices } from './api.ts';

export function SignOutAll(): ReactElement {
  const { t } = useTranslation(['settings', 'auth']);
  const { signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (open && element && !element.open) {
      element.showModal();
      cancel.current?.focus();
    }
  }, [open]);

  // Return focus once the modal is gone (the page behind is inert while it is open).
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);

  function close(): void {
    setOpen(false);
  }

  async function confirm(): Promise<void> {
    setPending(true);
    setFailed(false);
    try {
      await signOutAllDevices();
    } catch {
      setFailed(true);
      setPending(false);
      return;
    }
    // Every session is revoked server side: always end in the signed-out state.
    await signOut().catch(() => undefined);
  }

  // Escape (native `cancel` event) and backdrop clicks are ignored while the request is pending.
  function onCancel(event: SyntheticEvent): void {
    event.preventDefault();
    if (!pending) close();
  }

  // The browser can close the modal on its own (e.g. Chromium's second Escape while pending, when `cancel`
  // is not cancelable). Keep React state in sync so the button can reopen it [n1]. A failure stays visible
  // outside the dialog (see `failed && !open` below).
  function onClose(): void {
    setOpen(false);
  }

  function onBackdropClick(event: MouseEvent<HTMLDialogElement>): void {
    if (event.target === event.currentTarget && !pending) close();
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
        // The native element handles Escape (cancel event) and the backdrop click is a click on it.
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
        <dialog
          ref={dialog}
          aria-labelledby="signout-all-title"
          aria-describedby="signout-all-body"
          className="ui-dialog"
          onCancel={onCancel}
          onClose={onClose}
          onClick={onBackdropClick}
        >
          <h3 id="signout-all-title">{t('settings:signOutAll.confirmTitle')}</h3>
          <p id="signout-all-body">{t('settings:signOutAll.confirmBody')}</p>
          {failed ? <Alert tone="danger">{t('settings:signOutAll.failed')}</Alert> : null}
          <Button
            variant="danger"
            loading={pending}
            loadingLabel={t('auth:signOut.inProgress')}
            onClick={() => void confirm()}
          >
            {t('settings:signOutAll.confirm')}
          </Button>
          <Button ref={cancel} variant="ghost" disabled={pending} onClick={close}>
            {t('settings:signOutAll.cancel')}
          </Button>
        </dialog>
      ) : null}
    </section>
  );
}
