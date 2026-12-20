// [FR-038] [US-016] install prompt capture and iOS detection (CL-15).
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  captureInstallPrompt,
  getInstallMode,
  isIosSafari,
  promptInstall,
  resetInstallStateForTests,
} from './install.ts';

const IOS_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const IOS_CHROME =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/604.1';

describe('install', () => {
  afterEach(() => {
    resetInstallStateForTests();
    vi.restoreAllMocks();
  });

  it('[FR-038] [US-016] detects iOS Safari only', () => {
    expect(isIosSafari(IOS_SAFARI)).toBe(true);
    expect(isIosSafari(IOS_CHROME)).toBe(false);
    expect(isIosSafari('Mozilla/5.0 (X11; Linux x86_64) Chrome/120 Safari/537.36')).toBe(false);
  });

  it('[FR-038] [US-016] captures beforeinstallprompt and prompts on demand', async () => {
    const stop = captureInstallPrompt();
    expect(getInstallMode()).toBe('unavailable');
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: vi.fn().mockResolvedValue(undefined),
      userChoice: Promise.resolve({ outcome: 'accepted' as const }),
    });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(getInstallMode()).toBe('prompt');
    await expect(promptInstall()).resolves.toBe('accepted');
    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(getInstallMode()).toBe('installed');
    stop();
  });

  it('[FR-038] [US-016] reports iOS instructions mode and installed state', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IOS_SAFARI);
    expect(getInstallMode()).toBe('ios');
    const stop = captureInstallPrompt();
    window.dispatchEvent(new Event('appinstalled'));
    expect(getInstallMode()).toBe('installed');
    stop();
  });

  it('[FR-038] promptInstall resolves null when no prompt was captured', async () => {
    await expect(promptInstall()).resolves.toBeNull();
  });
});
