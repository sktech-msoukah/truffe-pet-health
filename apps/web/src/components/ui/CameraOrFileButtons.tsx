import type { ReactElement } from 'react';
import { FilePicker } from './FilePicker.tsx';

export interface CameraOrFileButtonsProps {
  onFiles: (files: File[]) => void;
  /** Translated labels. */
  takePhotoLabel: string;
  chooseFilesLabel: string;
  groupLabel: string;
  /** `accept` of the file picker input (the camera input is always `image/*`). */
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  hint?: string;
}

/**
 * CameraOrFileButtons [T007] [FR-123] [NFR-022]: two real buttons (>= 44 px, keyboard) that open
 * the native camera (`<input type="file" accept="image/*" capture="environment">`) and a file
 * picker. The inputs live in the shared FilePicker (CL-16: the only place allowed to render them).
 */
export function CameraOrFileButtons({
  accept = 'image/*,application/pdf',
  multiple = true,
  ...rest
}: CameraOrFileButtonsProps): ReactElement {
  return (
    <div className="ui-camera-or-file">
      <FilePicker accept={accept} multiple={multiple} {...rest} />
    </div>
  );
}
