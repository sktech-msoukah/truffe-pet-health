// [FR-039] [US-017] network status hook.
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useNetworkStatus } from './network-status.ts';

function setOnline(value: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value);
  window.dispatchEvent(new Event(value ? 'online' : 'offline'));
}

describe('useNetworkStatus', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('[FR-039] [US-017] reflects navigator.onLine and online/offline events', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const { result } = renderHook(() => useNetworkStatus());
    expect(result.current.online).toBe(true);
    act(() => {
      setOnline(false);
    });
    expect(result.current.online).toBe(false);
    act(() => {
      setOnline(true);
    });
    expect(result.current.online).toBe(true);
  });

  it('[FR-039] [US-017] removes listeners on unmount', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const remove = vi.spyOn(window, 'removeEventListener');
    renderHook(() => useNetworkStatus()).unmount();
    expect(remove).toHaveBeenCalledWith('offline', expect.any(Function));
    expect(remove).toHaveBeenCalledWith('online', expect.any(Function));
  });
});
