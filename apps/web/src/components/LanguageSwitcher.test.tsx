import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type i18n as I18n } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { LANG_STORAGE_KEY, initI18n } from '../i18n/index.ts';
import { LanguageSwitcher } from './LanguageSwitcher.tsx';

let i18n: I18n;

function renderSwitcher(): ReturnType<typeof render> {
  return render(
    <I18nextProvider i18n={i18n}>
      <LanguageSwitcher />
    </I18nextProvider>,
  );
}

beforeEach(async () => {
  window.localStorage.clear();
  i18n = await initI18n({ lng: 'fr' });
});

describe('LanguageSwitcher', () => {
  it('[PLT-03] [PFR-020] [FR-033] labels each language in its own language with lang attributes', () => {
    renderSwitcher();

    expect(screen.getByRole('group', { name: 'Choisir la langue' })).toBeInTheDocument();
    const fr = screen.getByRole('button', { name: 'Français' });
    const en = screen.getByRole('button', { name: 'English' });
    expect(fr).toHaveAttribute('lang', 'fr');
    expect(en).toHaveAttribute('lang', 'en');
    expect(fr).toHaveAttribute('aria-pressed', 'true');
    expect(en).toHaveAttribute('aria-pressed', 'false');
  });

  it('[PLT-03] [PFR-020] [FR-033] keyboard: Tab then Enter/Space switches language and aria-pressed', async () => {
    const user = userEvent.setup();
    renderSwitcher();

    await user.tab();
    expect(screen.getByRole('button', { name: 'Français' })).toHaveFocus();
    await user.tab();
    const en = screen.getByRole('button', { name: 'English' });
    expect(en).toHaveFocus();

    await user.keyboard('{Enter}');

    expect(await screen.findByRole('group', { name: 'Choose language' })).toBeInTheDocument();
    expect(en).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Français' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(en).toHaveFocus();
    expect(document.documentElement.lang).toBe('en');
    expect(window.localStorage.getItem(LANG_STORAGE_KEY)).toBe('en');

    await user.tab({ shift: true });
    await user.keyboard('[Space]');

    expect(await screen.findByRole('group', { name: 'Choisir la langue' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Français' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(document.documentElement.lang).toBe('fr');
  });

  it('[PLT-03] [PFR-020] announces the change in an aria-live region, in the new language', async () => {
    const user = userEvent.setup();
    renderSwitcher();

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toBeEmptyDOMElement();

    await user.click(screen.getByRole('button', { name: 'English' }));
    expect(await screen.findByText('Language changed: English')).toBe(status);

    await user.click(screen.getByRole('button', { name: 'Français' }));
    // Exact text, including the French no-break space (the default matcher collapses it).
    await waitFor(() => {
      expect(status.textContent).toBe('Langue modifiée : Français');
    });
  });

  it('[PLT-03] [PFR-020] clicking the active language does nothing', async () => {
    const user = userEvent.setup();
    renderSwitcher();

    await user.click(screen.getByRole('button', { name: 'Français' }));

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(window.localStorage.getItem(LANG_STORAGE_KEY)).toBeNull();
  });

  it('[PLT-03] [PFR-020] has no axe violations', async () => {
    const { container } = renderSwitcher();

    expect(await axe(container)).toHaveNoViolations();
  });
});
