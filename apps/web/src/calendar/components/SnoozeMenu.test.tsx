import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../../i18n/index.ts';
import { SnoozeMenu } from './SnoozeMenu.tsx';

async function show() {
  const i18n = await initI18n({ lng: 'en' });
  const onSnooze = vi.fn();
  const view = render(
    <I18nextProvider i18n={i18n}>
      <main>
        <SnoozeMenu onSnooze={onSnooze} />
      </main>
    </I18nextProvider>,
  );
  return { ...view, onSnooze };
}

describe('SnoozeMenu', () => {
  it('[FR-094] selects a preset with the keyboard, axe clean', async () => {
    const user = userEvent.setup();
    const { onSnooze, container } = await show();
    expect(await axe(container)).toHaveNoViolations();
    screen.getByRole('button', { name: 'Snooze reminders' }).focus();
    await user.keyboard('{Enter}{ArrowDown}{Enter}');
    expect(onSnooze).toHaveBeenCalledWith({ preset: '3d' });
  });

  it('[FR-094] snoozes until a chosen date', async () => {
    const user = userEvent.setup();
    const { onSnooze } = await show();
    await user.click(screen.getByRole('button', { name: 'Snooze reminders' }));
    await user.click(screen.getByRole('menuitem', { name: 'Until a date' }));
    await user.type(await screen.findByLabelText(/Snooze until/), '2027-05-01');
    await user.click(screen.getByRole('button', { name: 'Snooze' }));
    expect(onSnooze).toHaveBeenCalledWith({ until: '2027-05-01' });
  });

  it('[FR-094] refuses an empty date', async () => {
    const user = userEvent.setup();
    const { onSnooze } = await show();
    await user.click(screen.getByRole('button', { name: 'Snooze reminders' }));
    await user.click(screen.getByRole('menuitem', { name: 'Until a date' }));
    await user.click(await screen.findByRole('button', { name: 'Snooze' }));
    expect(onSnooze).not.toHaveBeenCalled();
  });
});
