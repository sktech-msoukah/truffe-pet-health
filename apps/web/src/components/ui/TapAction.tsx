import type { ReactElement } from 'react';

export type TapActionIcon = 'phone' | 'email' | 'map';

export interface TapActionProps {
  /** `tel:`, `mailto:`, `geo:` or `http(s):` (maps). Any other scheme renders plain text. */
  href: string;
  icon: TapActionIcon;
  /** Translated action label (e.g. "Call"). */
  label: string;
  /** The value acted on (phone number, address): user text, shown in full. */
  value: string;
  className?: string;
}

const ICON_PATHS: Record<TapActionIcon, string> = {
  phone:
    'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2z',
  email: 'M3 5h18v14H3zM3 7l9 6 9-6',
  map: 'M12 21s7-6.5 7-12a7 7 0 1 0-14 0c0 5.5 7 12 7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
};

const SAFE_SCHEMES = new Set(['tel:', 'mailto:', 'geo:', 'http:', 'https:', 'maps:']);

/** A `mailto:` carries one bare address: no query (`?subject=`, `&body=`), fragment or whitespace [L-2]. */
const BARE_MAILTO = /^mailto:[^\s@?&#]+@[^\s@?&#]+$/i;

function isSafeHref(href: string): boolean {
  const match = /^([a-z][a-z0-9+.-]*:)/i.exec(href.trim());
  if (match === null || !SAFE_SCHEMES.has((match[1] ?? '').toLowerCase())) return false;
  return (match[1] ?? '').toLowerCase() === 'mailto:' ? BARE_MAILTO.test(href.trim()) : true;
}

/**
 * TapAction [T007] [FR-175] [NFR-022]: a >= 44 x 44 px link with icon, label and value, for
 * `tel:`, `mailto:` and maps. Web links open in a new tab with `noopener noreferrer`.
 */
export function TapAction({ href, icon, label, value, className }: TapActionProps): ReactElement {
  const classes = ['ui-tap', className].filter(Boolean).join(' ');
  const content = (
    <>
      <svg className="ui-tap__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d={ICON_PATHS[icon]} />
      </svg>
      <span className="ui-tap__text">
        <span className="ui-tap__label">{label}</span>
        <span className="ui-tap__value" translate="no">
          {value}
        </span>
      </span>
    </>
  );
  if (!isSafeHref(href)) {
    return <span className={`${classes} ui-tap--static`}>{content}</span>;
  }
  const web = /^https?:/i.test(href.trim());
  return (
    <a
      className={classes}
      href={href}
      target={web ? '_blank' : undefined}
      rel={web ? 'noopener noreferrer' : undefined}
    >
      {content}
    </a>
  );
}
