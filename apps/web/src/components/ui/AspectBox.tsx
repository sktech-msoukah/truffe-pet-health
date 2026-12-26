import type { ReactElement, ReactNode } from 'react';

export interface AspectBoxProps {
  /** Intrinsic width and height (px or any unit): only their ratio is used. */
  width: number;
  height: number;
  children?: ReactNode;
  className?: string;
}

/**
 * AspectBox [T007] [FR-115] [NFR-022]: reserves the box of a thumbnail or page before the image
 * loads (no layout shift). No inline style: an empty SVG with a matching `viewBox` is the sizer
 * (`width: 100%; height: auto`), and the children are laid over it by CSS.
 */
export function AspectBox({ width, height, children, className }: AspectBoxProps): ReactElement {
  const w = width > 0 ? width : 1;
  const h = height > 0 ? height : 1;
  return (
    <div className={['ui-aspect', className].filter(Boolean).join(' ')}>
      <svg
        className="ui-aspect__sizer"
        viewBox={`0 0 ${String(w)} ${String(h)}`}
        aria-hidden="true"
        focusable="false"
      />
      <div className="ui-aspect__content">{children}</div>
    </div>
  );
}
