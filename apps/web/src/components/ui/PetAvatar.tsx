import { useState, type ReactElement } from 'react';

export type PetAvatarSize = 'sm' | 'md' | 'lg';

export interface PetAvatarProps {
  /** Photo URL; without it (or on load error) the species placeholder is shown. */
  src?: string | null;
  /** Species code ("dog", "cat", anything else gets the generic placeholder). */
  species?: string;
  /** Accessible text; empty = decorative (the name is next to it). */
  alt: string;
  size?: PetAvatarSize;
  className?: string;
}

/** Fixed pixel sizes, also set as `width`/`height` so the box is reserved before the image loads. */
export const PET_AVATAR_PX: Record<PetAvatarSize, number> = { sm: 48, md: 96, lg: 160 };

function Placeholder({ species, px }: { species?: string | undefined; px: number }): ReactElement {
  return (
    <svg
      viewBox="0 0 64 64"
      width={px}
      height={px}
      aria-hidden="true"
      focusable="false"
      className="ui-pet-avatar__placeholder"
      data-species={species === 'dog' || species === 'cat' ? species : 'other'}
    >
      <circle cx="32" cy="32" r="32" className="ui-pet-avatar__bg" />
      {species === 'cat' ? (
        <path
          d="M14 14l9 8a16 16 0 0 1 18 0l9-8v20a18 18 0 0 1-36 0z"
          className="ui-pet-avatar__fg"
        />
      ) : species === 'dog' ? (
        <path
          d="M10 18c4-4 10-2 12 4h20c2-6 8-8 12-4 2 8 0 14-4 16a14 14 0 0 1-36 0c-4-2-6-8-4-16z"
          className="ui-pet-avatar__fg"
        />
      ) : (
        <circle cx="32" cy="34" r="16" className="ui-pet-avatar__fg" />
      )}
    </svg>
  );
}

/** PetAvatar [T007] [FR-056] [NFR-002]: square, fixed size (no layout shift), species placeholder. */
export function PetAvatar({
  src,
  species,
  alt,
  size = 'md',
  className,
}: PetAvatarProps): ReactElement {
  const [failed, setFailed] = useState<string | null>(null);
  const px = PET_AVATAR_PX[size];
  const showImage = Boolean(src) && failed !== src;
  const decorative = alt === '';
  return (
    <span
      className={['ui-pet-avatar', `ui-pet-avatar--${size}`, className].filter(Boolean).join(' ')}
      role={decorative || showImage ? undefined : 'img'}
      aria-label={decorative || showImage ? undefined : alt}
    >
      {showImage ? (
        <img
          src={src!}
          alt={alt}
          width={px}
          height={px}
          className="ui-pet-avatar__img"
          onError={() => setFailed(src ?? null)}
        />
      ) : (
        <Placeholder species={species} px={px} />
      )}
    </span>
  );
}
