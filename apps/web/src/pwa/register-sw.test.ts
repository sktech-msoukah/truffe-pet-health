// [PLT-03] [PFR-020] Service worker registration module (T060), `virtual:pwa-register` mocked.
import type { RegisterSWOptions } from 'virtual:pwa-register';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as RegisterSw from './register-sw.ts';

const { updateSW, registerSW } = vi.hoisted(() => {
  const update = vi.fn<(reloadPage?: boolean) => Promise<void>>(() => Promise.resolve());
  const register = vi.fn<(options?: RegisterSWOptions) => typeof update>(() => update);
  return { updateSW: update, registerSW: register };
});

vi.mock('virtual:pwa-register', () => ({ registerSW }));

type RegisterModule = typeof RegisterSw;

async function loadModule(): Promise<RegisterModule> {
  vi.resetModules();
  return import('./register-sw.ts');
}

function stubServiceWorker(): void {
  Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true });
}

function lastOptions(): RegisterSWOptions {
  const options = registerSW.mock.calls.at(-1)?.[0];
  if (!options) throw new Error('registerSW was not called');
  return options;
}

describe('[PLT-03] [PFR-020] register-sw', () => {
  beforeEach(() => {
    registerSW.mockClear();
    updateSW.mockClear();
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
    Reflect.deleteProperty(globalThis, 'Capacitor');
  });

  it('[PLT-03] [PFR-020] does not register without the Service Worker API (jsdom, old browsers)', async () => {
    const mod = await loadModule();
    expect(mod.registerServiceWorker()).toBe(false);
    await vi.dynamicImportSettled();
    expect(registerSW).not.toHaveBeenCalled();
  });

  it('[PLT-03] [PFR-020] does not register inside the Capacitor native shell (architecture §18)', async () => {
    stubServiceWorker();
    Object.defineProperty(globalThis, 'Capacitor', {
      value: { isNativePlatform: () => true },
      configurable: true,
    });
    const mod = await loadModule();
    expect(mod.registerServiceWorker()).toBe(false);
    await vi.dynamicImportSettled();
    expect(registerSW).not.toHaveBeenCalled();
  });

  it('[PLT-03] [PFR-020] registers once, immediately, with prompt callbacks', async () => {
    stubServiceWorker();
    const mod = await loadModule();
    expect(mod.registerServiceWorker()).toBe(true);
    expect(mod.registerServiceWorker()).toBe(false);
    await vi.dynamicImportSettled();
    expect(registerSW).toHaveBeenCalledTimes(1);
    const options = lastOptions();
    expect(options.immediate).toBe(true);
    expect(options.onNeedRefresh).toBeTypeOf('function');
  });

  it('[PLT-03] [PFR-020] onNeedRefresh notifies subscribers, late subscribers and supports unsubscribe', async () => {
    stubServiceWorker();
    const mod = await loadModule();
    const early = vi.fn();
    const removed = vi.fn();
    mod.onNeedRefresh(early);
    const unsubscribe = mod.onNeedRefresh(removed);
    unsubscribe();
    mod.registerServiceWorker();
    await vi.dynamicImportSettled();
    expect(mod.isUpdatePending()).toBe(false);

    lastOptions().onNeedRefresh?.();

    expect(mod.isUpdatePending()).toBe(true);
    expect(early).toHaveBeenCalledTimes(1);
    expect(removed).not.toHaveBeenCalled();
    const late = vi.fn();
    mod.onNeedRefresh(late);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('[PLT-03] [PFR-020] onOfflineReady notifies subscribers', async () => {
    stubServiceWorker();
    const mod = await loadModule();
    const listener = vi.fn();
    mod.onOfflineReady(listener);
    mod.registerServiceWorker();
    await vi.dynamicImportSettled();
    lastOptions().onOfflineReady?.();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('[PLT-03] [PFR-020] updateServiceWorker activates the waiting worker with a reload', async () => {
    stubServiceWorker();
    const mod = await loadModule();
    await mod.updateServiceWorker();
    expect(updateSW).not.toHaveBeenCalled();

    mod.registerServiceWorker();
    await vi.dynamicImportSettled();
    await mod.updateServiceWorker();
    expect(updateSW).toHaveBeenCalledWith(true);
  });

  it('[PLT-03] [PFR-020] logs registration errors without throwing', async () => {
    stubServiceWorker();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const mod = await loadModule();
    mod.registerServiceWorker();
    await vi.dynamicImportSettled();
    lastOptions().onRegisterError?.(new Error('boom'));
    expect(error).toHaveBeenCalledWith(
      '[pwa] service worker registration failed',
      expect.any(Error),
    );
  });
});
