import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import {
  ConfirmByTyping,
  ImageCropper,
  PET_AVATAR_PX,
  PetAvatar,
  SegmentedControl,
  cropFrom,
  type ImageCrop,
} from './index.ts';

const cropperProps = {
  src: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
  label: 'Crop the photo',
  zoomLabel: 'Zoom',
  horizontalLabel: 'Horizontal position',
  verticalLabel: 'Vertical position',
};

describe('ImageCropper', () => {
  it('[FR-056] [NFR-022] is axe clean and emits the centred crop on mount', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <ImageCropper
        {...cropperProps}
        naturalWidth={2000}
        naturalHeight={1000}
        onChange={onChange}
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
    const last = onChange.mock.calls.at(-1)?.[0] as ImageCrop;
    expect(last.size).toBe(1);
    expect(last.left).toBeCloseTo(0.25);
    expect(last.top).toBeCloseTo(0);
    expect(screen.getByRole('group', { name: 'Crop the photo' })).toBeInTheDocument();
    expect(container.querySelector('style')).toBeNull();
  });

  it('[FR-056] [NFR-022] keyboard on the sliders produces the expected fractions', () => {
    const onChange = vi.fn();
    render(
      <ImageCropper
        {...cropperProps}
        naturalWidth={2000}
        naturalHeight={1000}
        onChange={onChange}
      />,
    );
    const horizontal = screen.getByLabelText('Horizontal position');
    // Native range inputs handle arrow/Home/End keys in browsers; jsdom does not, so apply the value change they produce.
    fireEvent.change(horizontal, { target: { value: '0' } });
    expect((onChange.mock.calls.at(-1)?.[0] as ImageCrop).left).toBeCloseTo(0);
    fireEvent.change(horizontal, { target: { value: '100' } });
    expect((onChange.mock.calls.at(-1)?.[0] as ImageCrop).left).toBeCloseTo(0.5);
    // Landscape: vertical movement is impossible at zoom 1, so the slider is disabled.
    expect(screen.getByLabelText('Vertical position')).toBeDisabled();
    const zoom = screen.getByLabelText('Zoom');
    fireEvent.change(zoom, { target: { value: '200' } });
    const zoomed = onChange.mock.calls.at(-1)?.[0] as ImageCrop;
    expect(zoomed.size).toBeCloseTo(0.5);
    expect(screen.getByLabelText('Vertical position')).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Vertical position'), { target: { value: '100' } });
    expect((onChange.mock.calls.at(-1)?.[0] as ImageCrop).top).toBeCloseTo(0.5);
  });

  it('[FR-056] cropFrom keeps the square inside the image', () => {
    const c = cropFrom(1000, 2000, 2, 1, 1);
    expect(c.size).toBe(0.5);
    expect(c.left).toBeCloseTo(0.5);
    expect(c.top + (c.size * 1000) / 2000).toBeCloseTo(1);
  });

  it('[FR-056] pointer drag moves the crop opposite to the pointer', () => {
    const onChange = vi.fn();
    render(
      <ImageCropper
        {...cropperProps}
        naturalWidth={2000}
        naturalHeight={2000}
        onChange={onChange}
      />,
    );
    const frame = screen.getByTestId('image-cropper-frame');
    frame.getBoundingClientRect = () => ({ width: 200, height: 200 }) as DOMRect;
    fireEvent.change(screen.getByLabelText('Zoom'), { target: { value: '200' } });
    const before = (onChange.mock.calls.at(-1)?.[0] as ImageCrop).left;
    fireEvent.pointerDown(frame, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(frame, { pointerId: 1, clientX: 50, clientY: 100 });
    fireEvent.pointerUp(frame, { pointerId: 1 });
    expect((onChange.mock.calls.at(-1)?.[0] as ImageCrop).left).toBeGreaterThan(before);
  });
});

describe('PetAvatar', () => {
  it('[NFR-002] reserves its square size and shows a labelled placeholder without a photo', async () => {
    const { container } = render(<PetAvatar species="dog" alt="Rex" size="lg" />);
    const avatar = screen.getByRole('img', { name: 'Rex' });
    expect(avatar).toHaveClass('ui-pet-avatar--lg');
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('width', String(PET_AVATAR_PX.lg));
    expect(svg).toHaveAttribute('height', String(PET_AVATAR_PX.lg));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[NFR-002] [NFR-022] photo has fixed width/height and falls back on error', async () => {
    const { container } = render(<PetAvatar src="/p.webp" species="cat" alt="Mia" />);
    const img = screen.getByRole('img', { name: 'Mia' });
    expect(img).toHaveAttribute('width', '96');
    expect(img).toHaveAttribute('height', '96');
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.error(img);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).toHaveAttribute('data-species', 'cat');
  });

  it('[NFR-022] an empty alt makes it decorative', () => {
    const { container } = render(<PetAvatar alt="" />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });
});

function Segmented(): ReactElement {
  const [v, setV] = useState('kg');
  return (
    <SegmentedControl
      legend="Range"
      value={v}
      onChange={setV}
      options={[
        { value: 'kg', label: 'Kilograms' },
        { value: 'g', label: 'Grams' },
        { value: 'lb', label: 'Pounds' },
      ]}
    />
  );
}

describe('SegmentedControl', () => {
  it('[FR-060] [NFR-022] is a labelled radio group operable with arrow keys; axe clean', async () => {
    const { container } = render(<Segmented />);
    expect(screen.getByRole('group', { name: 'Range' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Kilograms' })).toBeChecked();
    screen.getByRole('radio', { name: 'Kilograms' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Grams' })).toBeChecked();
    await userEvent.click(screen.getByText('Pounds'));
    expect(screen.getByRole('radio', { name: 'Pounds' })).toBeChecked();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('ConfirmByTyping', () => {
  function setup(onConfirm = vi.fn()) {
    const utils = render(
      <ConfirmByTyping
        label="Type the name"
        hint="Exactly as shown"
        expected="Rex"
        confirmLabel="Delete"
        matchStatus="Name matches"
        mismatchStatus="Name does not match"
        onConfirm={onConfirm}
      />,
    );
    return { ...utils, onConfirm };
  }

  it('[FR-055] [NFR-022] enables confirm only on an exact match and announces the state', async () => {
    const { container, onConfirm } = setup();
    const button = screen.getByRole('button', { name: 'Delete' });
    const input = screen.getByLabelText('Type the name');
    expect(button).toBeDisabled();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    await userEvent.type(input, 'rex');
    expect(button).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Name does not match');
    await userEvent.clear(input);
    await userEvent.type(input, 'Rex');
    expect(button).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent('Name matches');
    expect(input).toHaveAccessibleDescription(/Exactly as shown/);
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(button);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('[FR-055] [CL-12] trims the surrounding spaces and stays case-sensitive', async () => {
    setup();
    const button = screen.getByRole('button', { name: 'Delete' });
    await userEvent.type(screen.getByLabelText('Type the name'), '  Rex ');
    expect(button).toBeEnabled();
    await userEvent.clear(screen.getByLabelText('Type the name'));
    await userEvent.type(screen.getByLabelText('Type the name'), 'REX');
    expect(button).toBeDisabled();
  });

  it('[FR-055] [CL-12] compares in Unicode NFC (decomposed e + accent equals the composed letter)', async () => {
    render(
      <ConfirmByTyping
        label="Type the name"
        expected={'Ren\u00e9e'}
        confirmLabel="Delete"
        matchStatus="Name matches"
        mismatchStatus="Name does not match"
        onConfirm={vi.fn()}
      />,
    );
    await userEvent.type(screen.getByLabelText('Type the name'), ' Rene\u0301e ');
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
  });
});
