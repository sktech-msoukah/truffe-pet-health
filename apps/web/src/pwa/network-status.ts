// Network status hook [FR-039] (T017): `navigator.onLine` + online/offline events.
import { useSyncExternalStore } from 'react';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

const getOnline = (): boolean => navigator.onLine;
const getServerOnline = (): boolean => true;

export function useNetworkStatus(): { online: boolean } {
  const online = useSyncExternalStore(subscribe, getOnline, getServerOnline);
  return { online };
}
