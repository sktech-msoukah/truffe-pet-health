import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../../i18n/index.ts';
import { SkipDialog } from './SkipDialog.tsx';

async function show() {
  const i18n = await initI18n({ lng: 'en' });
  const onSubmit = vi.fn();
  const view = render(
    <I18nextProvider i18n={i18n}>
      <SkipDialog open onSubmit={onSubmit} onClose={vi.fn()} />
    </I18nextProvider>,
  );
  return { ...view, onSubmit };
}

describe('SkipDialog', () => {
  it('[FR-095] submits without a reason, axe clean', async () => {
    const user = userEvent.setup();
    const { onSubmit, container } = await show();
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(onSubmit).toHaveBeenCalledWith(undefined);
  });

  it('[FR-095] submits the trimmed reason', async () => {
    const user = userEvent.setup();
    const { onSubmit } = await show();
    await user.type(screen.getByLabelText('Reason (optional)'), '  Away  ');
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(onSubmit).toHaveBeenCalledWith({ reason: 'Away' });
  });

  it('[FR-095] refuses a reason over 200 characters', async () => {
    const user = userEvent.setup();
    const { onSubmit } = await show();
    await user.click(screen.getByLabelText('Reason (optional)'));
    await user.paste('x'.repeat(201));
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('too long');
  });
});
