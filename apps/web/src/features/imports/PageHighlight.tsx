// Highlight of the selected field on the source page [US-047] [FR-136] [FR-130] (CL-17): an SVG rectangle laid over the
// page image (viewBox 0 0 1 1, the box is normalised). No inline style: the geometry is in SVG attributes, the look in
// CSS. Without a box, a text says "Location not available".
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { boxRect, type Box } from './reviewHelpers.ts';
import '../../styles/imports-review.css';

export interface PageHighlightProps {
  /** Normalised `[x0, y0, x1, y1]` of the selected field on the shown page, when the model gave one. */
  box?: Box | undefined;
}

export function PageHighlight({ box }: PageHighlightProps): ReactElement {
  const { t } = useTranslation('imports');
  if (!box) {
    return (
      <p className="imports-highlight-none" role="status">
        {t('source.locationUnavailable')}
      </p>
    );
  }
  const rect = boxRect(box);
  return (
    <svg
      className="imports-highlight"
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      role="img"
      aria-label={t('review.highlight')}
      focusable="false"
    >
      <rect
        className="imports-highlight__rect"
        x={rect.x}
        y={rect.y}
        width={rect.width}
        height={rect.height}
        fill="none"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
