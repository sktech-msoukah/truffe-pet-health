import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import {
  AspectBox,
  EmergencyBadge,
  FilePicker,
  ProgressList,
  TapAction,
  UsageMeter,
  ZoomControls,
  usageLevel,
  zoomClass,
} from './index.ts';

describe('006 design-system additions', () => {
  it('[FR-116] [NFR-022] UsageMeter shows text and a named meter, never colour alone', async () => {
    const { container } = render(
      <UsageMeter
        label="Storage"
        used={45}
        max={50}
        valueText="45 of 50"
        stateText="Almost full"
      />,
    );
    expect(screen.getByText('45 of 50')).toBeVisible();
    expect(screen.getByText('Almost full')).toBeVisible();
    expect(screen.getByRole('meter', { name: 'Storage' })).toHaveAttribute('max', '50');
    expect(container.querySelector('.ui-usage')).toHaveAttribute('data-level', 'high');
    expect(usageLevel(50, 50)).toBe('full');
    expect(usageLevel(1, 50)).toBe('ok');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-116] [NFR-022] FilePicker keeps its buttons and accepts dropped files', async () => {
    const onFiles = vi.fn();
    const { container } = render(
      <FilePicker
        onFiles={onFiles}
        chooseFilesLabel="Choose files"
        groupLabel="Add documents"
        dropLabel="Drop files here"
        multiple
      />,
    );
    expect(screen.queryByTestId('filepicker-camera')).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose files' })).toBeEnabled();
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    fireEvent.drop(screen.getByTestId('filepicker-drop'), { dataTransfer: { files: [file] } });
    expect(onFiles).toHaveBeenCalledWith([file]);
    await userEvent.upload(screen.getByTestId('filepicker-files'), file);
    expect(onFiles).toHaveBeenCalledTimes(2);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-116] [NFR-022] ProgressList shows per-file text, a progress bar and a polite live region', async () => {
    const { container } = render(
      <ProgressList
        label="Files"
        announcement="1 of 2 sent"
        items={[
          { id: '1', name: 'a.pdf', status: 'uploading', statusLabel: 'Sending', progress: 40 },
          { id: '2', name: 'b.pdf', status: 'error', statusLabel: 'Failed', error: 'Too large' },
        ]}
      />,
    );
    expect(screen.getByText('Sending')).toBeVisible();
    expect(screen.getByText('Too large')).toBeVisible();
    expect(screen.getByRole('progressbar', { name: 'a.pdf' })).toHaveAttribute('value', '40');
    expect(screen.getByRole('status')).toHaveTextContent('1 of 2 sent');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-175] [NFR-022] TapAction renders safe links with label and value, text otherwise', async () => {
    const { container } = render(
      <div>
        <TapAction href="tel:+33478000000" icon="phone" label="Call" value="04 78 00 00 00" />
        <TapAction
          href="mailto:vet@example.org"
          icon="email"
          label="Email"
          value="vet@example.org"
        />
        <TapAction href="https://maps.example/?q=1" icon="map" label="Map" value="1 rue X" />
        <TapAction href="javascript:alert(1)" icon="map" label="Bad" value="nowhere" />
      </div>,
    );
    expect(screen.getByRole('link', { name: /Call/ })).toHaveAttribute('href', 'tel:+33478000000');
    expect(screen.getByRole('link', { name: /Email/ })).toHaveAttribute(
      'href',
      'mailto:vet@example.org',
    );
    const map = screen.getByRole('link', { name: /Map/ });
    expect(map).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getAllByRole('link')).toHaveLength(3);
    expect(screen.getByText('nowhere')).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-174] [NFR-022] EmergencyBadge shows an icon and a text label', async () => {
    const { container } = render(<EmergencyBadge label="Emergency" />);
    expect(screen.getByText('Emergency')).toBeVisible();
    expect(container.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-118] [NFR-022] ZoomControls steps through 100/150/200/300 and disables the ends', async () => {
    const onZoomChange = vi.fn();
    const props = {
      onZoomChange,
      groupLabel: 'Zoom',
      zoomInLabel: 'Zoom in',
      zoomOutLabel: 'Zoom out',
      resetLabel: 'Reset',
      keyHint: 'Keys: + - 0',
    };
    const { container, rerender } = render(
      <ZoomControls zoom={100} levelText="100 %" {...props} />,
    );
    expect(screen.getByRole('button', { name: 'Zoom out' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Reset' })).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(onZoomChange).toHaveBeenLastCalledWith(150);
    rerender(<ZoomControls zoom={300} levelText="300 %" {...props} />);
    expect(screen.getByRole('button', { name: 'Zoom in' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    onZoomChange.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(onZoomChange).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(onZoomChange).toHaveBeenLastCalledWith(200);
    expect(zoomClass(150)).toBe('ui-zoom--150');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-118] [NFR-022] MINOR-8 ZoomControls keeps the focus on a button that reaches its limit (WCAG 2.4.3)', async () => {
    const props = {
      onZoomChange: vi.fn(),
      groupLabel: 'Zoom',
      zoomInLabel: 'Zoom in',
      zoomOutLabel: 'Zoom out',
      resetLabel: 'Reset',
    };
    const { rerender } = render(<ZoomControls zoom={150} levelText="150 %" {...props} />);
    const out = screen.getByRole('button', { name: 'Zoom out' });
    out.focus();
    rerender(<ZoomControls zoom={100} levelText="100 %" {...props} />);
    expect(out).toHaveFocus();
    expect(out).not.toBeDisabled();
  });

  it('[FR-115] [NFR-022] AspectBox reserves the ratio without inline style', async () => {
    const { container } = render(
      <AspectBox width={800} height={600}>
        <img src="data:," alt="Page 1" />
      </AspectBox>,
    );
    expect(container.querySelector('svg')).toHaveAttribute('viewBox', '0 0 800 600');
    expect(container.querySelector('[style]')).toBeNull();
    expect(screen.getByRole('img', { name: 'Page 1' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});
