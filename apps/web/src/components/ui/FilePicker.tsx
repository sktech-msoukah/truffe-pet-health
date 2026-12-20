import { useId, useRef, type ChangeEvent, type ReactElement } from 'react';
import { Button } from './Button.tsx';

export interface FilePickerProps {
  /** Called with the selected files (camera or gallery/files). */
  onFiles: (files: File[]) => void;
  /** Translated label of the "Take photo" action. */
  takePhotoLabel: string;
  /** Translated label of the "Choose files" action. */
  chooseFilesLabel: string;
  /** Translated accessible name of the group. */
  groupLabel: string;
  /** `accept` of the "Choose files" input. */
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  /** Optional translated hint (accepted formats, size). */
  hint?: string;
}

/**
 * FilePicker [T018] [FR-040] [US-015] [US-016] [NFR-022] (CL-16): the only place allowed to
 * render `<input type="file">`. Two real buttons (>= 44 px) open visually hidden inputs, so
 * keyboard and screen-reader users get plain buttons.
 */
export function FilePicker({
  onFiles,
  takePhotoLabel,
  chooseFilesLabel,
  groupLabel,
  accept = 'image/*,application/pdf',
  multiple = false,
  disabled = false,
  hint,
}: FilePickerProps): ReactElement {
  const hintId = useId();
  const cameraRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);

  const handle = (event: ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    if (files.length > 0) onFiles(files);
    input.value = ''; // allow picking the same file again
  };

  return (
    <div
      role="group"
      aria-label={groupLabel}
      aria-describedby={hint ? hintId : undefined}
      className="ui-filepicker"
    >
      <div className="ui-filepicker__actions">
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() => {
            cameraRef.current?.click();
          }}
        >
          {takePhotoLabel}
        </Button>
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() => {
            filesRef.current?.click();
          }}
        >
          {chooseFilesLabel}
        </Button>
      </div>
      {hint ? (
        <p id={hintId} className="ui-filepicker__hint">
          {hint}
        </p>
      ) : null}
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled}
        data-testid="filepicker-camera"
        onChange={handle}
      />
      <input
        ref={filesRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled}
        data-testid="filepicker-files"
        onChange={handle}
      />
    </div>
  );
}
