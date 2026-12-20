// [FR-041] [US-017] update prompt.
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { registerDirtyForm } from '../forms/dirty-registry.ts';
import { createI18n } from '../i18n/index.ts';
import { UpdatePrompt } from './UpdatePrompt.tsx';

let trigger: (() => void) | undefined;
const updateServiceWorker = vi.fn().mockResolvedValue(undefined);

vi.mock('./register-sw.ts', () => ({
  isUpdatePending: () => false,
  onNeedRefresh: (listener: () => void) => {
    trigger = listener;
    return () => {
      trigger = undefined;
    };
  },
  updateServiceWorker: () => updateServiceWorker() as Promise<void>,
}));

async function setup() {
  const i18n = await createI18n('en');
  const view = render(
    <I18nextProvider i18n={i18n}>
      <UpdatePrompt />
    </I18nextProvider>,
  );
  return view;
}

describe('UpdatePrompt', () => {
  beforeEach(() => {
    updateServiceWorker.mockClear();
  });
  afterEach(() => {
    trigger = undefined;
  });

  it('[FR-041] [US-017] renders nothing until a new version waits', async () => {
    await setup();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('[FR-041] [US-017] shows the prompt, flushes drafts and reloads on accept', async () => {
    const flush = vi.fn();
    const unregister = registerDirtyForm({
      isDirty: () => true,
      hasExcludedInput: () => false,
      flush,
    });
    const { container } = await setup();
    act(() => trigger?.());
    expect(screen.getByRole('status')).toHaveTextContent('A new version is available, reload');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Your unsaved input will be restored after reloading.',
    );
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(flush).toHaveBeenCalledTimes(1);
    expect(updateServiceWorker).toHaveBeenCalledTimes(1);
    unregister();
  });

  it('[FR-041] [US-017] "Later" dismisses without reloading', async () => {
    await setup();
    act(() => trigger?.());
    await userEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(updateServiceWorker).not.toHaveBeenCalled();
  });

  it('[FR-041] [US-017] asks for confirmation when sensitive fields hold input', async () => {
    const unregister = registerDirtyForm({
      isDirty: () => true,
      hasExcludedInput: () => true,
      flush: vi.fn(),
    });
    await setup();
    act(() => trigger?.());
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(updateServiceWorker).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Sensitive fields (password, code) are not kept',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(updateServiceWorker).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await userEvent.click(screen.getByRole('button', { name: 'Reload anyway' }));
    expect(updateServiceWorker).toHaveBeenCalledTimes(1);
    unregister();
  });
});
