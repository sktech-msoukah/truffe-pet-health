import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';
import { AccountDeleted } from './AccountDeleted.tsx';

describe('AccountDeleted', () => {
  it('[US-011] [FR-025] [NFR-022] confirms the deletion, mentions the email and allows re-sign-up', async () => {
    const i18n = await initI18n({ lng: 'en' });
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <AccountDeleted />
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect(
      screen.getByRole('heading', { level: 1, name: 'Your account has been deleted' }),
    ).toBeTruthy();
    expect(screen.getByText('A confirmation email has been sent to you.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Create an account' }).getAttribute('href')).toBe(
      '/sign-up',
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
