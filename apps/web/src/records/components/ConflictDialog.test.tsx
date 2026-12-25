import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../../i18n/index.ts';
import { ConflictDialog, diffFields } from './ConflictDialog.tsx';

async function show(props: Partial<Parameters<typeof ConflictDialog>[0]> = {}) {
  const i18n = await initI18n({ lng: 'en' });
  const onReload = vi.fn();
  const onOverwrite = vi.fn();
  const view = render(
    <I18nextProvider i18n={i18n}>
      <ConflictDialog
        open
        mine={{ category: 'visit', reason: 'my reason', notes: 'same', clinic: 'Clinic A' }}
        current={{ category: 'visit', reason: 'their reason', notes: 'same', version: 4 }}
        onReload={onReload}
        onOverwrite={onOverwrite}
        {...props}
      />
    </I18nextProvider>,
  );
  return { ...view, onReload, onOverwrite };
}

describe('diffFields', () => {
  it('[FR-213] lists only the fields that differ and ignores bookkeeping fields', () => {
    expect(
      diffFields(
        { reason: 'a', notes: 'x', version: 1, updatedAt: 'a' },
        { reason: 'b', notes: 'x', version: 2, updatedAt: 'b' },
      ),
    ).toEqual([{ key: 'reason', mine: 'a', current: 'b' }]);
  });
  it('[FR-213] a missing field equals empty; arrays and objects compare by value', () => {
    expect(diffFields({ a: '', b: [1] }, { b: [1] })).toEqual([]);
    expect(
      diffFields({ end: { type: 'days', count: 3 } }, { end: { type: 'days', count: 4 } }),
    ).toHaveLength(1);
  });
});

describe('ConflictDialog', () => {
  it('[US-030] [FR-213] [CL-15] shows mine vs current for the differing fields only', async () => {
    await show();
    const dialog = screen.getByRole('dialog', { name: 'This record changed on another device' });
    expect(within(dialog).getByText('my reason')).toBeInTheDocument();
    expect(within(dialog).getByText('their reason')).toBeInTheDocument();
    expect(within(dialog).getByText('Clinic A')).toBeInTheDocument();
    expect(within(dialog).getByText('(empty)')).toBeInTheDocument();
    expect(within(dialog).queryByText('same')).toBeNull();
    expect(within(dialog).getByRole('columnheader', { name: 'Your version' })).toBeInTheDocument();
    expect(
      within(dialog).getByRole('columnheader', { name: 'Current version' }),
    ).toBeInTheDocument();
  });

  it('[US-030] [FR-213] [CL-15] Reload and Overwrite call their handler; Escape does not decide', async () => {
    const user = userEvent.setup();
    const { onReload, onOverwrite } = await show();
    await user.keyboard('{Escape}');
    expect(onReload).not.toHaveBeenCalled();
    expect(onOverwrite).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Overwrite' }));
    expect(onOverwrite).toHaveBeenCalledTimes(1);
  });

  it('[FR-213] [FR-079] renders values as plain text, translate="no", and is axe clean', async () => {
    const { baseElement } = await show({
      mine: { reason: '<b>bold</b>' },
      current: { reason: 'x' },
    });
    const cell = screen.getByText('<b>bold</b>');
    expect(cell).toHaveAttribute('translate', 'no');
    expect(await axe(baseElement)).toHaveNoViolations();
  });
});
