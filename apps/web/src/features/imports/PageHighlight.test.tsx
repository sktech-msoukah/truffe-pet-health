import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { PageHighlight } from './PageHighlight.tsx';

describe('PageHighlight', () => {
  it('[FR-130] [FR-136] draws the normalised box as SVG attributes (no inline style); axe clean', async () => {
    const { container } = await renderWithApp(<PageHighlight box={[0.5, 0.6, 0.1, 0.2]} />);
    const svg = screen.getByRole('img', { name: 'Highlighted location of the selected field' });
    expect(svg).toHaveAttribute('viewBox', '0 0 1 1');
    const rect = svg.querySelector('rect');
    expect(rect).toHaveAttribute('x', '0.1');
    expect(rect).toHaveAttribute('y', '0.2');
    expect(Number(rect?.getAttribute('width'))).toBeCloseTo(0.4);
    expect(container.querySelector('[style]')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-130] says "Location not available" without a box', async () => {
    await renderWithApp(<PageHighlight />);
    expect(screen.getByText('Location not available')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
