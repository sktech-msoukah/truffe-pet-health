// Offline-aware submit [FR-039] (T017, CL-14): while offline the submit is not sent,
// the form keeps its input and shows "You are offline, try again when connected".
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNetworkStatus } from '../pwa/network-status.ts';

export interface OfflineAwareSubmit<A extends unknown[]> {
  /** Wrap the real submit; resolves without calling it when offline. */
  submit: (...args: A) => Promise<void>;
  offline: boolean;
  /** Translated message shown after a blocked submit, else null. */
  offlineMessage: string | null;
  /** Use on submit buttons: true while offline. */
  disabled: boolean;
}

export function useOfflineAwareSubmit<A extends unknown[]>(
  action: (...args: A) => Promise<void> | void,
): OfflineAwareSubmit<A> {
  const { t } = useTranslation('pwa');
  const { online } = useNetworkStatus();
  const [blocked, setBlocked] = useState(false);

  const submit = useCallback(
    async (...args: A): Promise<void> => {
      if (!online) {
        setBlocked(true);
        return;
      }
      setBlocked(false);
      await action(...args);
    },
    [online, action],
  );

  return {
    submit,
    offline: !online,
    offlineMessage: !online && blocked ? t('offline.submit') : null,
    disabled: !online,
  };
}
