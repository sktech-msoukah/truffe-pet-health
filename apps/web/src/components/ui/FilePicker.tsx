import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type ReactElement,
} from 'react';
import { Button } from './Button.tsx';

export interface FilePickerProps {
  /** Called with the selected files (camera or gallery/files). */
  onFiles: (files: File[]) => void;
  /** Translated label of the "Take photo" action. Omit it to hide the camera action [006]. */
  takePhotoLabel?: string;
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
  /**
   * Translated text of a drag and drop zone [006] [FR-116]. When set, files dropped on the zone
   * are passed to `onFiles` (the buttons stay the keyboard path). Omit it for no zone.
   */
  dropLabel?: string;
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
  dropLabel,
}: FilePickerProps): ReactElement {
  const hintId = useId();
  const cameraRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);

  const [dragging, setDragging] = useState(false);

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    const dropped = Array.from(event.dataTransfer.files);
    if (dropped.length > 0) onFiles(multiple ? dropped : dropped.slice(0, 1));
  };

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
      className={['ui-filepicker', dragging ? 'ui-filepicker--dragging' : '']
        .filter(Boolean)
        .join(' ')}
    >
      {dropLabel ? (
        <div
          className="ui-filepicker__drop"
          data-testid="filepicker-drop"
          onDragOver={(event) => {
            event.preventDefault();
            if (!disabled) setDragging(true);
          }}
          onDragLeave={() => {
            setDragging(false);
          }}
          onDrop={handleDrop}
        >
          {dropLabel}
        </div>
      ) : null}
      <div className="ui-filepicker__actions">
        {takePhotoLabel ? (
          <Button
            variant="secondary"
            disabled={disabled}
            onClick={() => {
              cameraRef.current?.click();
            }}
          >
            {takePhotoLabel}
          </Button>
        ) : null}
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
      {takePhotoLabel ? (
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
      ) : null}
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
