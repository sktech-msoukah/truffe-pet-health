import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import {
  CameraOrFileButtons,
  CheckToggle,
  ConfidenceBadge,
  FieldFlag,
  SplitView,
  StepIndicator,
} from './index.ts';

function Toggle(): ReactElement {
  const [on, setOn] = useState(false);
  return <CheckToggle pressed={on} onPressedChange={setOn} label="I checked this value" />;
}

describe('007 design-system additions', () => {
  it('[FR-130] [NFR-022] ConfidenceBadge shows an icon and text for every level', async () => {
    const { container } = render(
      <div>
        <ConfidenceBadge level="high" label="High confidence" />
        <ConfidenceBadge level="medium" label="Medium confidence" />
        <ConfidenceBadge level="low" label="Low confidence" />
      </div>,
    );
    expect(screen.getByText('High confidence')).toBeVisible();
    expect(screen.getByText('Low confidence').closest('.ui-confidence')).toHaveAttribute(
      'data-level',
      'low',
    );
    expect(container.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(3);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-138] [NFR-022] FieldFlag shows an icon and text for each kind', async () => {
    const { container } = render(
      <div>
        <FieldFlag kind="not_found" label="Not found" />
        <FieldFlag kind="not_readable" label="Not readable" />
        <FieldFlag kind="check" label="Check this value" />
      </div>,
    );
    expect(screen.getByText('Not found')).toBeVisible();
    expect(screen.getByText('Not readable')).toBeVisible();
    expect(screen.getByText('Check this value')).toBeVisible();
    expect(container.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(3);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-138] [NFR-022] CheckToggle toggles aria-pressed with mouse and keyboard', async () => {
    const { container } = render(<Toggle />);
    const button = screen.getByRole('button', { name: 'I checked this value' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(container.querySelector('.ui-check-toggle__icon')).not.toBeNull();
    button.focus();
    await userEvent.keyboard(' ');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-138] CheckToggle ignores clicks when disabled', async () => {
    const onChange = vi.fn();
    render(<CheckToggle pressed={false} onPressedChange={onChange} label="Checked" disabled />);
    await userEvent.click(screen.getByRole('button', { name: 'Checked' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('[FR-136] [NFR-022] SplitView keeps both panes and switches tabs with arrows', async () => {
    const onPaneChange = vi.fn();
    const { container } = render(
      <SplitView
        document={<p>Page image</p>}
        proposals={<p>Proposed values</p>}
        documentLabel="Document"
        proposalsLabel="Proposals"
        tabListLabel="View"
        onPaneChange={onPaneChange}
      />,
    );
    const root = container.querySelector('.ui-split');
    expect(root).toHaveAttribute('data-pane', 'document');
    expect(screen.getByText('Page image')).toBeInTheDocument();
    expect(screen.getByText('Proposed values')).toBeInTheDocument();
    const docTab = screen.getByRole('tab', { name: 'Document' });
    expect(docTab).toHaveAttribute('aria-selected', 'true');
    docTab.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Proposals' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Proposals' })).toHaveFocus();
    expect(root).toHaveAttribute('data-pane', 'proposals');
    expect(onPaneChange).toHaveBeenLastCalledWith('proposals');
    await userEvent.click(screen.getByRole('tab', { name: 'Document' }));
    expect(root).toHaveAttribute('data-pane', 'document');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-136] SplitView honours a controlled pane', () => {
    const { container } = render(
      <SplitView
        document={<p>A</p>}
        proposals={<p>B</p>}
        documentLabel="Document"
        proposalsLabel="Proposals"
        tabListLabel="View"
        pane="proposals"
      />,
    );
    expect(container.querySelector('.ui-split')).toHaveAttribute('data-pane', 'proposals');
  });

  it('[FR-123] [NFR-022] StepIndicator marks the current step and shows every state as text', async () => {
    const { container } = render(
      <StepIndicator
        label="Import steps"
        summary="Step 2 of 3"
        doneText="Done"
        currentText="Current step"
        upcomingText="To do"
        current={1}
        steps={[
          { id: 'a', label: 'Pet' },
          { id: 'b', label: 'Files' },
          { id: 'c', label: 'Send' },
        ]}
      />,
    );
    expect(screen.getByText('Step 2 of 3')).toBeVisible();
    expect(screen.getByText('Done')).toBeVisible();
    expect(screen.getByText('Current step')).toBeVisible();
    expect(screen.getByText('To do')).toBeVisible();
    const items = screen.getAllByRole('listitem');
    expect(items[1]).toHaveAttribute('aria-current', 'step');
    expect(items[0]).not.toHaveAttribute('aria-current');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-123] [NFR-022] CameraOrFileButtons uses a camera capture input and a file input', async () => {
    const onFiles = vi.fn();
    const { container } = render(
      <CameraOrFileButtons
        onFiles={onFiles}
        takePhotoLabel="Take a photo"
        chooseFilesLabel="Choose files"
        groupLabel="Add pages"
        hint="Photos or PDF"
      />,
    );
    expect(screen.getByRole('group', { name: 'Add pages' })).toHaveAccessibleDescription(
      'Photos or PDF',
    );
    const camera = screen.getByTestId('filepicker-camera');
    expect(camera).toHaveAttribute('accept', 'image/*');
    expect(camera).toHaveAttribute('capture', 'environment');
    expect(screen.getByTestId('filepicker-files')).toHaveAttribute('multiple');
    expect(screen.getByRole('button', { name: 'Take a photo' })).toBeEnabled();
    const photo = new File(['x'], 'p.jpg', { type: 'image/jpeg' });
    await userEvent.upload(camera, photo);
    expect(onFiles).toHaveBeenCalledWith([photo]);
    const pdf = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    await userEvent.upload(screen.getByTestId('filepicker-files'), pdf);
    expect(onFiles).toHaveBeenLastCalledWith([pdf]);
    expect(await axe(container)).toHaveNoViolations();
  });
});
