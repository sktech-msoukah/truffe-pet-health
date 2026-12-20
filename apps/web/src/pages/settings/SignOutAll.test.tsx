import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SignOutAll } from './SignOutAll.tsx';
import { renderEn } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));
const auth = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock('../../auth/AuthProvider.tsx', () => ({
  useAuth: () => ({ signOut: auth.signOut, status: 'signedIn' }),
}));

beforeEach(() => {
  api.apiRequest.mockReset();
  auth.signOut.mockReset();
  auth.signOut.mockResolvedValue(undefined);
});

/** Opens the confirmation and starts the request, which stays pending until the test settles it. */
async function startPendingSignOut(
  user: ReturnType<typeof userEvent.setup>,
): Promise<HTMLDialogElement> {
  await user.click(screen.getByRole('button', { name: 'Sign out of all devices' }));
  await user.click(screen.getByRole('button', { name: 'Sign out everywhere' }));
  return document.querySelector<HTMLDialogElement>('dialog')!;
}

/** What Chromium does on a second Escape while pending: the non-cancelable `cancel` is followed by a native close. */
function browserClosesDialog(dialog: HTMLDialogElement): void {
  fireEvent(dialog, new Event('cancel', { cancelable: false }));
  dialog.removeAttribute('open');
  fireEvent(dialog, new Event('close'));
}

describe('SignOutAll', () => {
  it('[US-005] [FR-010] [n1] a browser-initiated close while pending clears the dialog state, a failure stays visible and the button reopens it', async () => {
    let reject!: (reason: unknown) => void;
    api.apiRequest.mockReturnValue(
      new Promise((_, rej) => {
        reject = rej;
      }),
    );
    const user = userEvent.setup();
    await renderEn(<SignOutAll />);
    const dialog = await startPendingSignOut(user);

    browserClosesDialog(dialog);
    await waitFor(() => expect(document.querySelector('dialog')).toBeNull());

    reject(new Error('network'));
    expect(
      await screen.findByText('Signing out of all devices failed. Try again.'),
    ).toBeInTheDocument();
    expect(auth.signOut).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Sign out of all devices' }));
    expect(document.querySelector('dialog')).toHaveAttribute('open');
  });

  it('[US-005] [FR-010] [n1] a success after a browser-initiated close still ends in the signed-out state', async () => {
    let resolve!: () => void;
    api.apiRequest.mockReturnValue(
      new Promise<void>((res) => {
        resolve = res;
      }),
    );
    const user = userEvent.setup();
    await renderEn(<SignOutAll />);
    const dialog = await startPendingSignOut(user);

    browserClosesDialog(dialog);
    await waitFor(() => expect(document.querySelector('dialog')).toBeNull());

    resolve();
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(1));
    expect(
      screen.queryByText('Signing out of all devices failed. Try again.'),
    ).not.toBeInTheDocument();
  });
});
