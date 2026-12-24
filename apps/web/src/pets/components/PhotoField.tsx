// Photo section of PetFormPage [US-020] [FR-056] [NFR-022]: FilePicker (camera or gallery), 10 MB and type check
// on the client, local preview with the ImageCropper when the browser can decode the file, otherwise the
// "centred, adjust later" note. The file lives in memory only (never in a draft, never in browser storage).
import { PHOTO_CONTENT_TYPES, MAX_PHOTO_BYTES, type Crop } from '@truffe-pet-health/shared';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  FilePicker,
  ImageCropper,
  PetAvatar,
  type ImageCrop,
} from '../../components/ui/index.ts';

export interface PickedPhoto {
  file: File;
  /** Undefined when the browser cannot decode the file (the server centres it). */
  crop?: Crop;
}

export interface PhotoFieldProps {
  petName: string;
  species?: string;
  /** Thumbnail of the current photo (edit). */
  currentUrl?: string | undefined;
  onChange: (photo: PickedPhoto | null) => void;
  /** Removes the current photo (edit); omitted on create. */
  onRemoveCurrent?: () => void;
  disabled?: boolean;
}

type Preview =
  | { state: 'decoding' }
  | { state: 'ready'; url: string; width: number; height: number }
  | { state: 'unavailable' };

const ACCEPT = PHOTO_CONTENT_TYPES.join(',');

export function PhotoField({
  petName,
  species,
  currentUrl,
  onChange,
  onRemoveCurrent,
  disabled = false,
}: PhotoFieldProps): ReactElement {
  const { t } = useTranslation('pets');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const crop = useRef<Crop | undefined>(undefined);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });

  // Decode locally; revoke the object URL when the file changes or the field unmounts.
  useEffect(() => {
    if (!file) return undefined;
    let cancelled = false;
    let url: string | null = null;
    const fallback = (): void => {
      if (cancelled) return;
      setPreview({ state: 'unavailable' });
      onChangeRef.current({ file });
    };
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      fallback();
      return () => {
        cancelled = true;
      };
    }
    url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        setPreview({
          state: 'ready',
          url: url ?? '',
          width: image.naturalWidth,
          height: image.naturalHeight,
        });
      } else fallback();
    };
    image.onerror = fallback;
    image.src = url;
    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file]);

  function pick(files: File[]): void {
    const next = files[0];
    if (!next) return;
    crop.current = undefined;
    if (next.size > MAX_PHOTO_BYTES) {
      setFile(null);
      setPreview(null);
      setError(t('photo.tooLarge'));
      onChange(null);
      return;
    }
    if (!(PHOTO_CONTENT_TYPES as readonly string[]).includes(next.type)) {
      setFile(null);
      setPreview(null);
      setError(t('photo.unsupported'));
      onChange(null);
      return;
    }
    setError(null);
    setPreview({ state: 'decoding' });
    setFile(next);
  }

  function clear(): void {
    setFile(null);
    setPreview(null);
    setError(null);
    onChange(null);
  }

  return (
    <fieldset className="pets-form__section" disabled={disabled}>
      <legend className="pets-form__legend">{t('form.sections.photo')}</legend>
      {currentUrl && !file ? (
        <div className="pets-form__current-photo">
          <PetAvatar
            src={currentUrl}
            {...(species ? { species } : {})}
            alt={t('profile.photoAlt', { name: petName })}
            size="md"
          />
          {onRemoveCurrent ? (
            <Button variant="secondary" onClick={onRemoveCurrent}>
              {t('photo.remove')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <FilePicker
        groupLabel={t('photo.label')}
        takePhotoLabel={t('photo.take')}
        chooseFilesLabel={file || currentUrl ? t('photo.change') : t('photo.choose')}
        accept={ACCEPT}
        hint={t('photo.hint')}
        disabled={disabled}
        onFiles={pick}
      />
      <div className="pets-form__live" role="status">
        {error ? <p className="ui-field__error">{error}</p> : null}
        {preview?.state === 'unavailable' ? <p>{t('photo.crop.previewUnavailable')}</p> : null}
      </div>
      {file && preview?.state === 'ready' ? (
        <ImageCropper
          src={preview.url}
          naturalWidth={preview.width}
          naturalHeight={preview.height}
          label={t('photo.crop.title')}
          zoomLabel={t('photo.crop.zoom')}
          horizontalLabel={t('photo.crop.horizontal')}
          verticalLabel={t('photo.crop.vertical')}
          onChange={(next: ImageCrop) => {
            crop.current = next;
            onChangeRef.current({ file, crop: next });
          }}
        />
      ) : null}
      {file ? (
        <Button variant="ghost" onClick={clear}>
          {t('photo.remove')}
        </Button>
      ) : null}
    </fieldset>
  );
}
