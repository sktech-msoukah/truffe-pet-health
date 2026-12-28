import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { FieldRow, type FieldRowProps } from './FieldRow.tsx';
import { FILE1 } from './review-test-helpers.ts';

const field = (extra: Record<string, unknown> = {}): FieldRowProps['field'] => ({
  value: 'L123',
  status: 'found',
  confidence: 'low',
  sources: [{ fileId: FILE1, page: 2, box: [0.1, 0.1, 0.2, 0.2] }],
  requiresAck: true,
  acknowledged: false,
  edited: false,
  ...extra,
});

async function setup(
  props: Partial<FieldRowProps> = {},
): Promise<{ props: FieldRowProps; container: HTMLElement }> {
  const full: FieldRowProps = {
    name: 'batch',
    field: field(),
    tabbable: true,
    onRowFocus: vi.fn(),
    selected: false,
    fileNumberOf: () => 1,
    onShowSource: vi.fn(),
    onAcknowledge: vi.fn(),
    onEdit: vi.fn(),
    ...props,
  };
  const { container } = await renderWithApp(
    <ul>
      <FieldRow {...full} />
    </ul>,
  );
  return { props: full, container };
}

describe('FieldRow', () => {
  it('[FR-130] [FR-138] shows value, confidence (icon + text), the check flag and the Checked toggle; axe clean', async () => {
    const { props, container } = await setup();
    expect(screen.getByText('L123')).toBeInTheDocument();
    expect(screen.getByText('Low confidence')).toBeInTheDocument();
    expect(screen.getByText('Check this field before accepting.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'I checked Batch number' }));
    expect(props.onAcknowledge).toHaveBeenCalledWith('batch', true);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-138] flags "Not found" and "Not readable" with text', async () => {
    await setup({ field: field({ status: 'not_found', value: undefined }) });
    expect(screen.getByText('Not found')).toBeInTheDocument();
  });

  it('[FR-138] flags "Not readable"', async () => {
    await setup({ field: field({ status: 'not_readable', value: undefined }) });
    expect(screen.getByText('Not readable')).toBeInTheDocument();
  });

  it('[FR-143] edits inline, shows "Edited by you" and cancels with Escape', async () => {
    const { props } = await setup({ field: field({ edited: true, requiresAck: false }) });
    expect(screen.getByText('Edited by you')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Batch number' }));
    const input = screen.getByRole('textbox', { name: 'Edit Batch number' });
    await userEvent.clear(input);
    await userEvent.type(input, 'X9{Enter}');
    expect(props.onEdit).toHaveBeenCalledWith('batch', 'X9');
    await userEvent.click(screen.getByRole('button', { name: 'Edit Batch number' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(props.onEdit).toHaveBeenCalledTimes(1);
  });

  it('[FR-130] source link calls onShowSource; no source says "Location not available"', async () => {
    const { props } = await setup();
    await userEvent.click(
      screen.getByRole('button', { name: 'Show on the document: File 1, page 2' }),
    );
    expect(props.onShowSource).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: FILE1, page: 2 }),
    );
  });

  it('[FR-130] a field without source says "Location not available"', async () => {
    await setup({ field: field({ sources: [] }) });
    expect(screen.getByText('Location not available')).toBeInTheDocument();
  });
  it('[US-072] [FR-211] the "Report a problem" action appears only with onReport and passes the field and its label', async () => {
    const onReport = vi.fn();
    await setup({ onReport });
    await userEvent.click(
      screen.getByRole('button', { name: 'Report a problem with Batch number' }),
    );
    expect(onReport).toHaveBeenCalledWith('batch', 'Batch number');
  });

  it('[US-072] [FR-211] no report action without onReport', async () => {
    await setup();
    expect(screen.queryByRole('button', { name: /Report a problem/ })).not.toBeInTheDocument();
  });
});
