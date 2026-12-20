// [FR-039] [US-017] offline-aware submit and offline banner.
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { createI18n } from '../i18n/index.ts';
import { OfflineBanner } from '../pwa/OfflineBanner.tsx';
import { useOfflineAwareSubmit } from './useOfflineAwareSubmit.ts';

function setOnline(value: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value);
  window.dispatchEvent(new Event(value ? 'online' : 'offline'));
}

function Form({ action }: { action: () => Promise<void> }): ReactElement {
  const { submit, offlineMessage, disabled } = useOfflineAwareSubmit(action);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input aria-label="field" defaultValue="" />
      <button type="submit" aria-disabled={disabled || undefined}>
        go
      </button>
      {offlineMessage ? <p role="alert">{offlineMessage}</p> : null}
    </form>
  );
}

async function renderWith(ui: ReactElement, lng: 'en' | 'fr' = 'en') {
  const i18n = await createI18n(lng);
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
}

describe('useOfflineAwareSubmit', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('[FR-039] [US-017] submits when online', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const action = vi.fn().mockResolvedValue(undefined);
    await renderWith(<Form action={action} />);
    await userEvent.click(screen.getByRole('button', { name: 'go' }));
    expect(action).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('[FR-039] [US-017] offline: no request, message shown, typed input kept', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const action = vi.fn().mockResolvedValue(undefined);
    const { container } = await renderWith(<Form action={action} />);
    await userEvent.type(screen.getByLabelText('field'), 'hello');
    await userEvent.click(screen.getByRole('button', { name: 'go' }));
    expect(action).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'You are offline, try again when connected',
    );
    expect(screen.getByLabelText('field')).toHaveValue('hello');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-039] [US-017] message is translated (FR)', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await renderWith(<Form action={vi.fn()} />, 'fr');
    await userEvent.click(screen.getByRole('button', { name: 'go' }));
    expect(screen.getByRole('alert').textContent).toMatch(/hors ligne/i);
  });
});

describe('OfflineBanner', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('[FR-039] [US-017] shows the offline banner, then a transient "back online" notice', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const { container } = await renderWith(<OfflineBanner />);
    expect(screen.queryByRole('status')).toBeNull();
    act(() => {
      setOnline(false);
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'You are offline. Some actions are unavailable.',
    );
    expect(screen.getByRole('status')).toHaveTextContent('Your input has been kept.');
    expect(await axe(container)).toHaveNoViolations();
    vi.useFakeTimers();
    act(() => {
      setOnline(true);
    });
    expect(screen.getByRole('status')).toHaveTextContent('Connection restored.');
    act(() => {
      vi.advanceTimersByTime(4500);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });
});
