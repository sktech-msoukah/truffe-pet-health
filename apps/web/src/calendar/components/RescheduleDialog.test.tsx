import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../../i18n/index.ts';
import { RescheduleDialog } from './RescheduleDialog.tsx';

async function show(props: Partial<Parameters<typeof RescheduleDialog>[0]> = {}) {
  const i18n = await initI18n({ lng: 'en' });
  const onSubmit = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <I18nextProvider i18n={i18n}>
      <RescheduleDialog
        open
        dueDate="2027-03-03"
        dueTime="09:30"
        onSubmit={onSubmit}
        onClose={onClose}
        {...props}
      />
    </I18nextProvider>,
  );
  return { ...view, onSubmit, onClose };
}

describe('RescheduleDialog', () => {
  it('[FR-088] uses native date and time inputs prefilled, axe clean', async () => {
    const { container } = await show();
    expect(screen.getByLabelText(/New date/)).toHaveValue('2027-03-03');
    expect(screen.getByLabelText(/New time/)).toHaveAttribute('type', 'time');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-088] submits by keyboard; an empty time becomes null', async () => {
    const user = userEvent.setup();
    const { onSubmit } = await show();
    await user.clear(screen.getByLabelText(/New time/));
    await user.keyboard('{Enter}');
    expect(onSubmit).toHaveBeenCalledWith({ dueDate: '2027-03-03', dueTime: null });
  });

  it('[FR-088] refuses an empty date', async () => {
    const user = userEvent.setup();
    const { onSubmit } = await show();
    await user.clear(screen.getByLabelText(/New date/));
    await user.click(screen.getByRole('button', { name: 'Reschedule' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/This field is required/)).toBeInTheDocument();
  });

  it('[NFR-022] shows a server error and closes on Escape', async () => {
    const user = userEvent.setup();
    const { onClose } = await show({ error: 'Boom' });
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});
