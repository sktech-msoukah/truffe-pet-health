import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';
import { ImportComingSoon } from './ImportComingSoon.tsx';

describe('ImportComingSoon', () => {
  it.each([
    ['en', 'Add a pet'],
    ['fr', 'Ajouter un animal'],
  ] as const)('[FR-045] [US-019] (%s) links back to "Add a pet"; axe clean', async (lng, name) => {
    const i18n = await initI18n({ lng });
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <ImportComingSoon />
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name })).toHaveAttribute('href', '/app/pets/new');
    expect(await axe(container)).toHaveNoViolations();
  });
});
