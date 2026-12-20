// Install entry support [FR-038] (T017, CL-15): captures `beforeinstallprompt` where
// supported and detects iOS Safari (manual "Share, then Add to Home Screen").
import { useSyncExternalStore } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

export type InstallMode = 'installed' | 'prompt' | 'ios' | 'unavailable';

let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
let snapshot: InstallMode | null = null;

function emit(): void {
  snapshot = null;
  for (const listener of listeners) listener();
}

/** iPhone/iPad/iPod Safari (not Chrome/Firefox/Edge on iOS, which cannot add to home screen the same way). */
export function isIosSafari(ua: string = navigator.userAgent): boolean {
  const ios =
    /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
  return ios && ua.includes('Safari') && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
}

/** True when running as an installed app. */
export function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches)
  );
}

/** Starts listening; call once at startup, before first render. Returns the cleanup. */
export function captureInstallPrompt(target: Window = window): () => void {
  const onPrompt = (event: Event): void => {
    event.preventDefault();
    deferred = event as BeforeInstallPromptEvent;
    emit();
  };
  const onInstalled = (): void => {
    deferred = null;
    installed = true;
    emit();
  };
  target.addEventListener('beforeinstallprompt', onPrompt);
  target.addEventListener('appinstalled', onInstalled);
  return () => {
    target.removeEventListener('beforeinstallprompt', onPrompt);
    target.removeEventListener('appinstalled', onInstalled);
  };
}

export function getInstallMode(): InstallMode {
  if (installed || isStandalone()) return 'installed';
  if (deferred) return 'prompt';
  if (isIosSafari()) return 'ios';
  return 'unavailable';
}

/** Shows the native install prompt; resolves to the user's choice, or null when not available. */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | null> {
  const event = deferred;
  if (!event) return null;
  await event.prompt();
  const { outcome } = await event.userChoice;
  deferred = null;
  if (outcome === 'accepted') installed = true;
  emit();
  return outcome;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): InstallMode {
  snapshot ??= getInstallMode();
  return snapshot;
}

export function useInstallMode(): InstallMode {
  return useSyncExternalStore(subscribe, getSnapshot, () => 'unavailable');
}

/** Test helper: resets the module state. */
export function resetInstallStateForTests(): void {
  deferred = null;
  installed = false;
  emit();
}
