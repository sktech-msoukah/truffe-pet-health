import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { ConfirmFooter, type ConfirmFooterProps } from './ConfirmFooter.tsx';

const props = (extra: Partial<ConfirmFooterProps> = {}): ConfirmFooterProps => ({
  saveLabel: 'Save to Rex’s record',
  undecided: 0,
  canConfirm: true,
  groupsBlocked: false,
  mismatchBlocked: false,
  canAcceptAll: false,
  acceptingAll: false,
  onAcceptAll: vi.fn(),
  keepOriginals: true,
  onKeepOriginalsChange: vi.fn(),
  confirming: false,
  onSaveWithoutOriginals: vi.fn(),
  onConfirm: vi.fn(),
  autosave: 'idle',
  autosaveFailed: false,
  ...extra,
});

const disc3 = (): HTMLElement => screen.getByRole('checkbox', { name: /I confirm I have checked/ });

describe('ConfirmFooter', () => {
  it('[FR-143] shows DISC-1 and keeps save disabled until DISC-3 is ticked; axe clean', async () => {
    const p = props();
    const { container } = await renderWithApp(<ConfirmFooter {...p} />);
    expect(screen.getByText(/does not provide veterinary advice/)).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save to Rex’s record' });
    expect(save).toBeDisabled();
    expect(screen.getByText('Tick the confirmation box to save.')).toBeInTheDocument();
    await userEvent.click(disc3());
    expect(save).toBeEnabled();
    await userEvent.click(save);
    expect(p.onConfirm).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-138] save stays disabled with "N proposals left to review"', async () => {
    await renderWithApp(<ConfirmFooter {...props({ undecided: 2, canConfirm: false })} />);
    await userEvent.click(disc3());
    expect(screen.getByRole('button', { name: 'Save to Rex’s record' })).toBeDisabled();
    expect(screen.getByText('2 proposals left to review')).toBeInTheDocument();
  });

  it('[FR-132] unassigned groups and mismatches block the save with a reason', async () => {
    await renderWithApp(
      <ConfirmFooter {...props({ groupsBlocked: true, mismatchBlocked: true })} />,
    );
    expect(screen.getByText('Assign each group to a pet before confirming.')).toBeInTheDocument();
    expect(screen.getByText('Resolve the number mismatch before confirming.')).toBeInTheDocument();
  });

  it('[FR-139] "Accept all remaining" only when allowed', async () => {
    const p = props({ undecided: 2, canConfirm: false, canAcceptAll: true });
    await renderWithApp(<ConfirmFooter {...p} />);
    await userEvent.click(screen.getByRole('button', { name: 'Accept all remaining' }));
    expect(p.onAcceptAll).toHaveBeenCalled();
  });

  it('[FR-139] without permission the button is absent', async () => {
    await renderWithApp(<ConfirmFooter {...props({ undecided: 2, canConfirm: false })} />);
    expect(screen.queryByRole('button', { name: 'Accept all remaining' })).not.toBeInTheDocument();
  });

  it('[FR-134] the keep originals toggle and the storage refusal action', async () => {
    const p = props({ error: 'storage' });
    await renderWithApp(<ConfirmFooter {...p} />);
    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Keep the original files in my documents' }),
    );
    expect(p.onKeepOriginalsChange).toHaveBeenCalledWith(false);
    await userEvent.click(
      screen.getByRole('button', { name: 'Turn off and save without the originals' }),
    );
    expect(p.onSaveWithoutOriginals).toHaveBeenCalled();
  });

  it('[FR-144] [FR-214] autosave status and the 202 progress are announced', async () => {
    await renderWithApp(
      <ConfirmFooter
        {...props({ autosave: 'saving', confirming: true, progress: { done: 1, total: 4 } })}
      />,
    );
    expect(screen.getByText('Saving…', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText('1 of 4 saved')).toBeInTheDocument();
  });

  it('[FR-144] shows "Saved" and the save failure', async () => {
    await renderWithApp(
      <ConfirmFooter {...props({ autosave: 'saved', autosaveFailed: true, error: 'failed' })} />,
    );
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(screen.getByText('The change could not be saved. Try again.')).toBeInTheDocument();
    expect(screen.getByText(/could not be saved\. Nothing is lost/)).toBeInTheDocument();
  });
});
