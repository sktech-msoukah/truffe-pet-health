import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../../i18n/index.ts';
import { ScopeDialog } from './ScopeDialog.tsx';

async function show() {
  const i18n = await initI18n({ lng: 'en' });
  const onChoose = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <I18nextProvider i18n={i18n}>
      <ScopeDialog open onChoose={onChoose} onClose={onClose} />
    </I18nextProvider>,
  );
  return { ...view, onChoose, onClose };
}

describe('ScopeDialog', () => {
  it('[FR-088] preselects "this occurrence only", axe clean', async () => {
    const user = userEvent.setup();
    const { onChoose, container } = await show();
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onChoose).toHaveBeenCalledWith('this');
  });

  it('[FR-088] picks "following" with the keyboard', async () => {
    const user = userEvent.setup();
    const { onChoose } = await show();
    await user.click(screen.getByLabelText('This occurrence only'));
    await user.keyboard('{ArrowDown}');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onChoose).toHaveBeenCalledWith('following');
  });

  it('[NFR-022] cancel closes', async () => {
    const user = userEvent.setup();
    const { onClose } = await show();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
  });
});
