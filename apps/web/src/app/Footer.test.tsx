import { render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';
import { Footer } from './Footer.tsx';

const renderFooter = () =>
  render(
    <RouterProvider
      router={createMemoryRouter([{ path: '*', element: <Footer /> }], { initialEntries: ['/'] })}
    />,
  );

describe('Footer', () => {
  beforeEach(async () => {
    await initI18n({ lng: 'en' });
  });

  it('[US-012] [FR-028] links the five legal documents', async () => {
    renderFooter();
    const nav = await screen.findByRole('navigation', { name: 'Legal information' });
    const hrefs = within(nav)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      '/legal/terms',
      '/legal/privacy',
      '/legal/ai-disclaimer',
      '/legal/legal-notice',
      '/legal/accessibility',
    ]);
  });

  it('[FR-031] shows the DISC-1 disclaimer in the footer', async () => {
    renderFooter();
    const aside = await screen.findByRole('complementary', { name: 'Truffe disclaimer' });
    expect(aside).toHaveTextContent('does not provide veterinary advice');
  });

  it('[NFR-022] has no axe violations', async () => {
    const { container } = renderFooter();
    await screen.findByRole('navigation');
    expect(await axe(container)).toHaveNoViolations();
  });
});
