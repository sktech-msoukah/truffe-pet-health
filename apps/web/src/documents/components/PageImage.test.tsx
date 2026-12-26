import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithApp } from '../test-helpers.tsx';
import { PageImage } from './PageImage.tsx';

vi.setConfig({ testTimeout: 30_000 });

const props = { url: 'https://s3.example/p1.webp', width: 1200, height: 1600, alt: 'Page 1 of 3' };

describe('PageImage', () => {
  it('[US-043] [FR-116] reserves the page box and shows the image with its alternative text; axe clean', async () => {
    const { container } = await renderWithApp(<PageImage {...props} onExpired={vi.fn()} />);
    const img = screen.getByRole('img', { name: 'Page 1 of 3' });
    expect(img).toHaveAttribute('src', props.url);
    expect(container.querySelector('svg.ui-aspect__sizer')).toHaveAttribute(
      'viewBox',
      '0 0 1200 1600',
    );
    expect(container.querySelector('[style]')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-043] [FR-121] [CL-09] asks for fresh addresses when S3 refuses the image, then shows an error with a retry', async () => {
    const onExpired = vi.fn();
    await renderWithApp(<PageImage {...props} onExpired={onExpired} />);
    const img = screen.getByRole('img');
    fireEvent.error(img);
    fireEvent.error(img);
    expect(onExpired).toHaveBeenCalledTimes(2);
    fireEvent.error(img);
    expect(await screen.findByRole('alert')).toHaveTextContent('This page could not be loaded');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onExpired).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('img')).toBeInTheDocument();
  });
});
