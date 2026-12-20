import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { FilePicker, type FilePickerProps } from './FilePicker.tsx';

function setup(props: Partial<FilePickerProps> = {}) {
  const onFiles = vi.fn();
  const utils = render(
    <FilePicker
      onFiles={onFiles}
      takePhotoLabel="Prendre une photo"
      chooseFilesLabel="Choisir des fichiers"
      groupLabel="Ajouter un document"
      {...props}
    />,
  );
  return { onFiles, ...utils };
}

describe('FilePicker', () => {
  it('[FR-040] [US-016] offers two labelled buttons in a named group', () => {
    setup({ hint: 'JPEG, PNG ou PDF' });
    const group = screen.getByRole('group', { name: 'Ajouter un document' });
    expect(group).toHaveAccessibleDescription('JPEG, PNG ou PDF');
    expect(screen.getByRole('button', { name: 'Prendre une photo' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Choisir des fichiers' })).toBeEnabled();
  });

  it('[FR-040] [US-015] the camera input uses capture="environment" and image/*', () => {
    setup();
    const cam = screen.getByTestId('filepicker-camera');
    expect(cam).toHaveAttribute('capture', 'environment');
    expect(cam).toHaveAttribute('accept', 'image/*');
    expect(cam).not.toHaveAttribute('multiple');
  });

  it('[FR-040] the files input defaults to image/* + pdf and honours accept/multiple', () => {
    const { unmount } = setup();
    expect(screen.getByTestId('filepicker-files')).toHaveAttribute(
      'accept',
      'image/*,application/pdf',
    );
    unmount();
    setup({ accept: '.pdf', multiple: true });
    const files = screen.getByTestId('filepicker-files');
    expect(files).toHaveAttribute('accept', '.pdf');
    expect(files).toHaveAttribute('multiple');
  });

  it('[FR-040] [NFR-022] both actions open their input from the keyboard', async () => {
    const user = userEvent.setup();
    setup();
    const clicks: string[] = [];
    for (const id of ['filepicker-camera', 'filepicker-files']) {
      screen.getByTestId(id).addEventListener('click', () => clicks.push(id));
    }
    await user.tab();
    expect(screen.getByRole('button', { name: 'Prendre une photo' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Choisir des fichiers' })).toHaveFocus();
    await user.keyboard(' ');
    expect(clicks).toEqual(['filepicker-camera', 'filepicker-files']);
  });

  it('[FR-040] [US-016] reports the selected files and resets the input', async () => {
    const user = userEvent.setup();
    const { onFiles } = setup({ multiple: true });
    const a = new File(['a'], 'a.png', { type: 'image/png' });
    const b = new File(['b'], 'b.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByTestId('filepicker-files'), [a, b]);
    expect(onFiles).toHaveBeenCalledWith([a, b]);
    await user.upload(screen.getByTestId('filepicker-camera'), a);
    expect(onFiles).toHaveBeenCalledTimes(2);
  });

  it('[FR-040] disabled disables both buttons and inputs', () => {
    setup({ disabled: true });
    expect(screen.getByRole('button', { name: 'Prendre une photo' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Choisir des fichiers' })).toBeDisabled();
    expect(screen.getByTestId('filepicker-files')).toBeDisabled();
  });

  it('[FR-040] [NFR-022] has no axe violations', async () => {
    const { container } = setup({ hint: 'JPEG, PNG ou PDF' });
    expect(await axe(container)).toHaveNoViolations();
  });
});
