// "Send feedback" entry [US-072] [FR-211] [NFR-022] (CL-17): a button in the signed-in shell (menu and footer) and in
// the back office. It opens the lazy `FeedbackDialog`; offline it is disabled with the explanation next to it.
import { lazy, Suspense, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/index.ts';
import { useNetworkStatus } from '../pwa/network-status.ts';
import '../styles/feedback.css';

const FeedbackDialog = lazy(async () => ({
  default: (await import('./FeedbackDialog.tsx')).FeedbackDialog,
}));

export function FeedbackEntry({ className }: { className?: string }): ReactElement {
  const { t } = useTranslation('feedback');
  const { online } = useNetworkStatus();
  const [open, setOpen] = useState(false);
  // Mounted on the first opening and kept, so the dialog can return focus to this button when it closes.
  const [mounted, setMounted] = useState(false);
  const hintId = `feedback-offline-${className ?? 'entry'}`;
  return (
    <span className={['feedback-entry', className].filter(Boolean).join(' ')}>
      <Button
        variant="ghost"
        aria-disabled={!online || undefined}
        aria-describedby={online ? undefined : hintId}
        onClick={() => {
          if (!online) return;
          setMounted(true);
          setOpen(true);
        }}
      >
        {t('entry.label')}
      </Button>
      {online ? null : (
        <span id={hintId} className="feedback-entry__offline">
          {t('entry.offline')}
        </span>
      )}
      {mounted ? (
        <Suspense fallback={null}>
          <FeedbackDialog
            open={open}
            onClose={() => {
              setOpen(false);
            }}
          />
        </Suspense>
      ) : null}
    </span>
  );
}
