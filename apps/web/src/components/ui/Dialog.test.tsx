import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog.tsx';

function Nested({ onOuter, onInner }: { onOuter: () => void; onInner: () => void }) {
  return (
    <Dialog open onClose={onOuter} title="Outer">
      <Dialog
        open
        onClose={onInner}
        title="Inner"
        actions={
          <button type="button" onClick={onInner}>
            Close inner
          </button>
        }
      />
    </Dialog>
  );
}

describe('Dialog nesting [NFR-022]', () => {
  it('closing the inner dialog (button, Escape, native close) does not call the outer onClose', () => {
    const outer = vi.fn();
    const inner = vi.fn();
    render(<Nested onOuter={outer} onInner={inner} />);
    const dialogs = document.querySelectorAll('dialog');
    const innerDialog = dialogs[1]!;
    const outerDialog = dialogs[0]!;

    fireEvent.click(screen.getByRole('button', { name: 'Close inner', hidden: true }));
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();

    fireEvent(innerDialog, new Event('cancel', { cancelable: true }));
    expect(inner).toHaveBeenCalledTimes(2);
    expect(outer).not.toHaveBeenCalled();

    fireEvent(innerDialog, new Event('close'));
    expect(inner).toHaveBeenCalledTimes(3);
    expect(outer).not.toHaveBeenCalled();

    fireEvent(outerDialog, new Event('cancel', { cancelable: true }));
    expect(outer).toHaveBeenCalledTimes(1);
  });
});
