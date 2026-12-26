import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithApp } from '../test-helpers.tsx';
import { DeleteDocumentDialog } from './DeleteDocumentDialog.tsx';

vi.setConfig({ testTimeout: 30_000 });

describe('DeleteDocumentDialog', () => {
  it('[US-043] [FR-118] [CL-11] shows the confirmation text, focuses Cancel and deletes nothing until confirmed; axe clean', async () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const { baseElement } = await renderWithApp(
      <DeleteDocumentDialog open title="Rabies card" onCancel={onCancel} onConfirm={onConfirm} />,
    );
    expect(
      await screen.findByText(
        /“Rabies card” will be permanently deleted\. Health record entries linked to it keep all their data\./,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep document' })).toHaveFocus();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(await axe(baseElement)).toHaveNoViolations();
    await userEvent.click(screen.getByRole('button', { name: 'Keep document' }));
    expect(onCancel).toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Delete document' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('[US-043] [FR-118] announces an error', async () => {
    await renderWithApp(
      <DeleteDocumentDialog
        open
        title="X"
        errorText="Failed."
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed.');
  });
});
