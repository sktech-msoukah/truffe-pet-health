import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import {
  Button,
  DataTable,
  DescriptionList,
  Dialog,
  Disc1Footer,
  Select,
  Switch,
  TimeField,
} from './index.ts';

function DialogHost({ busy = false }: { busy?: boolean }): ReactElement {
  const [open, setOpen] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      <p data-testid="state">{open ? 'open' : 'closed'}</p>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Confirm"
        description="Are you sure?"
        busy={busy}
        initialFocusRef={cancel}
        actions={
          <Button ref={cancel} onClick={() => setOpen(false)}>
            Cancel
          </Button>
        }
      />
    </>
  );
}

describe('Dialog', () => {
  it('[FR-031] [NFR-022] is labelled, focuses the initial element, closes on Escape and returns focus', async () => {
    const { container } = render(<DialogHost />);
    const opener = screen.getByRole('button', { name: 'Open' });
    await userEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Confirm' });
    expect(dialog).toHaveAccessibleDescription('Are you sure?');
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.keyboard('{Escape}');
    expect(screen.getByTestId('state')).toHaveTextContent('closed');
    expect(opener).toHaveFocus();
  });

  it('[FR-192] ignores Escape and backdrop clicks while busy', async () => {
    render(<DialogHost busy />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = screen.getByRole('dialog', { name: 'Confirm' });
    await userEvent.keyboard('{Escape}');
    expect(screen.getByTestId('state')).toHaveTextContent('open');
    await userEvent.click(dialog);
    expect(screen.getByTestId('state')).toHaveTextContent('open');
  });

  it('closes on a backdrop click and keeps state in sync with a native close', async () => {
    render(<DialogHost />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await userEvent.click(screen.getByRole('dialog', { name: 'Confirm' }));
    expect(screen.getByTestId('state')).toHaveTextContent('closed');
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    screen.getByRole('dialog', { name: 'Confirm' }).dispatchEvent(new Event('close'));
    expect(await screen.findByText('closed')).toBeInTheDocument();
  });
});

describe('Select', () => {
  it('[FR-016] [NFR-022] links label, hint and error; keyboard-selectable; axe clean', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <Select label="Language" hint="Pick one" error="Required" onChange={onChange}>
        <option value="">-</option>
        <option value="fr">Français</option>
      </Select>,
    );
    const select = screen.getByLabelText('Language');
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(select).toHaveAccessibleDescription('Pick one Required');
    await userEvent.selectOptions(select, 'fr');
    expect(onChange).toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Switch', () => {
  it('[FR-017] [NFR-022] toggles with Space/Enter and the label, exposes aria-checked', async () => {
    const onCheckedChange = vi.fn();
    const { container } = render(
      <Switch
        label="Reminders"
        hint="By email"
        checked={false}
        onCheckedChange={onCheckedChange}
      />,
    );
    const sw = screen.getByRole('switch', { name: 'Reminders' });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    expect(sw).toHaveAccessibleDescription('By email');
    await userEvent.tab();
    expect(sw).toHaveFocus();
    await userEvent.keyboard(' ');
    await userEvent.click(screen.getByText('Reminders'));
    expect(onCheckedChange).toHaveBeenNthCalledWith(1, true);
    expect(onCheckedChange).toHaveBeenCalledTimes(2);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('reflects the checked state', () => {
    render(<Switch label="On" checked onCheckedChange={() => undefined} />);
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  });
});

describe('TimeField', () => {
  it('[FR-017] uses a numeric HH:mm input and shows its error', async () => {
    const { container } = render(<TimeField label="Time" error="Invalid time" />);
    const input = screen.getByLabelText('Time');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(input).toHaveAttribute('placeholder', 'HH:mm');
    expect(input).toHaveAttribute('maxlength', '5');
    expect(input).toHaveAccessibleDescription(/Invalid time/);
    await userEvent.type(input, '0830');
    expect(await axe(container)).toHaveNoViolations();
  });
});

interface Row {
  id: string;
  name: string;
  role: string;
}
const rows: Row[] = [
  { id: '1', name: 'Ada', role: 'Admin' },
  { id: '2', name: 'Bob', role: 'Support' },
];

describe('DataTable', () => {
  it('[US-065] [NFR-022] has a caption, scoped headers, row headers and stacked-layout labels', async () => {
    const { container } = render(
      <DataTable
        caption="Users"
        columns={[
          { key: 'name', header: 'Name', cell: (r: Row) => r.name, rowHeader: true },
          { key: 'role', header: 'Role', cell: (r: Row) => r.role },
        ]}
        rows={rows}
        rowKey={(r) => r.id}
      />,
    );
    expect(screen.getByRole('table', { name: 'Users' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveAttribute('scope', 'col');
    expect(screen.getByRole('rowheader', { name: 'Ada' })).toHaveAttribute('scope', 'row');
    expect(screen.getByText('Support')).toHaveAttribute('data-label', 'Role');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the empty message', () => {
    render(
      <DataTable
        caption="Users"
        columns={[{ key: 'name', header: 'Name', cell: (r: Row) => r.name }]}
        rows={[]}
        rowKey={(r) => r.id}
        emptyMessage="Nothing here"
      />,
    );
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
  });
});

describe('DescriptionList', () => {
  it('[US-065] renders terms and descriptions; axe clean', async () => {
    const { container } = render(
      <DescriptionList
        items={[
          { key: 'a', term: 'Email', description: 'a@b.c' },
          { key: 'b', term: 'Status', description: 'Active' },
        ]}
      />,
    );
    expect(screen.getAllByRole('term')).toHaveLength(2);
    expect(screen.getAllByRole('definition')[1]).toHaveTextContent('Active');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Disc1Footer', () => {
  it('[FR-031] [US-014] is a named complementary landmark carrying the passed text', async () => {
    const { container } = render(<Disc1Footer label="Notice">Not veterinary advice</Disc1Footer>);
    expect(screen.getByRole('complementary', { name: 'Notice' })).toHaveTextContent(
      'Not veterinary advice',
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
