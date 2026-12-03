// Service worker registration [PLT-03] [PFR-020] (ADR-0008, T060).
// `registerType: 'prompt'`: a new version waits until the user accepts the update.
// This module has no UI: slice 001 subscribes with `onNeedRefresh` and calls
// `updateServiceWorker()` from its update prompt (FR-041).
// Importing `virtual:pwa-register` makes vite-plugin-pwa drop its injected registerSW.js;
// the code is bundled in an external chunk (no inline script, CSP plan D8). The import is
// dynamic so environments without the Service Worker API (jsdom tests, old browsers, the
// native shell) never load it, and the virtual module stays out of the main chunk.

import type { RegisterSWOptions } from 'virtual:pwa-register';

type Listener = () => void;

const needRefreshListeners = new Set<Listener>();
const offlineReadyListeners = new Set<Listener>();
let needRefresh = false;
let offlineReady = false;
let registered = false;
let updateSW: ((reloadPage?: boolean) => Promise<void>) | undefined;

interface CapacitorGlobal {
  Capacitor?: { isNativePlatform?: () => boolean };
}

/** The native shell serves bundled assets: no service worker there (architecture §18 item 7). */
function isNativeShell(): boolean {
  return (globalThis as CapacitorGlobal).Capacitor?.isNativePlatform?.() === true;
}

function notify(listeners: Set<Listener>): void {
  for (const listener of listeners) listener();
}

const registerOptions: RegisterSWOptions = {
  immediate: true,
  onNeedRefresh() {
    needRefresh = true;
    notify(needRefreshListeners);
  },
  onOfflineReady() {
    offlineReady = true;
    notify(offlineReadyListeners);
  },
  onRegisterError(error: unknown) {
    console.error('[pwa] service worker registration failed', error);
  },
};

/**
 * Registers the service worker once. Returns `false` when no registration happens
 * (no Service Worker API, native shell, or already registered).
 */
export function registerServiceWorker(): boolean {
  if (registered) return false;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  if (isNativeShell()) return false;
  registered = true;
  void import('virtual:pwa-register')
    .then(({ registerSW }) => {
      updateSW = registerSW(registerOptions);
    })
    .catch((error: unknown) => {
      registered = false;
      console.error('[pwa] service worker module failed to load', error);
    });
  return true;
}

/**
 * Subscribes to "a new version is waiting". Called immediately when an update is
 * already pending. Returns the unsubscribe function.
 */
export function onNeedRefresh(listener: Listener): () => void {
  needRefreshListeners.add(listener);
  if (needRefresh) listener();
  return () => {
    needRefreshListeners.delete(listener);
  };
}

/** Subscribes to "the app shell is cached for offline use". Returns the unsubscribe function. */
export function onOfflineReady(listener: Listener): () => void {
  offlineReadyListeners.add(listener);
  if (offlineReady) listener();
  return () => {
    offlineReadyListeners.delete(listener);
  };
}

/** True when a new service worker is waiting for `updateServiceWorker()`. */
export function isUpdatePending(): boolean {
  return needRefresh;
}

/** Activates the waiting service worker and reloads the page. No-op before registration. */
export async function updateServiceWorker(): Promise<void> {
  if (updateSW === undefined) return;
  await updateSW(true);
}
