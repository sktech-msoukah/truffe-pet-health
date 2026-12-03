import { resources } from '@truffe-pet-health/shared/i18n';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ConfigErrorScreen, detectBootLang } from './ConfigErrorScreen.tsx';

describe('config error screen', () => {
  it.each(['fr', 'en'] as const)(
    '[PLT-03] [PFR-020] renders the accessible config-error message in %s with no axe violations',
    async (lang) => {
      const messages = resources[lang].common.configError;
      const { container } = render(<ConfigErrorScreen lang={lang} onRetry={() => undefined} />);

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(messages.title);
      expect(alert).toHaveTextContent(messages.body);
      const heading = screen.getByRole('heading', { level: 1, name: messages.title });
      expect(heading).toHaveFocus();
      expect(screen.getByRole('main')).toHaveAttribute('lang', lang);
      expect(document.documentElement.lang).toBe(lang);
      expect(screen.getByRole('button', { name: messages.retry })).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    },
  );

  it('[PLT-03] [PFR-020] calls onRetry from the keyboard', async () => {
    const onRetry = vi.fn();
    const user = userEvent.setup();
    render(<ConfigErrorScreen lang="en" onRetry={onRetry} />);

    await user.tab();
    await user.keyboard('{Enter}');

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('[PLT-03] [PFR-020] [FR-033] picks the boot language from the browser: unsupported-only gives en, none gives fr', () => {
    const storage = window.localStorage;
    storage.clear();
    expect(detectBootLang({ storage, languages: ['en-GB', 'fr'] })).toBe('en');
    expect(detectBootLang({ storage, languages: ['de-DE', 'fr-BE'] })).toBe('fr');
    expect(detectBootLang({ storage, languages: ['es'] })).toBe('en');
    expect(detectBootLang({ storage, languages: ['de-DE'] })).toBe('en');
    expect(detectBootLang({ storage, languages: [] })).toBe('fr');
  });

  it('[PLT-03] [PFR-020] [FR-033] the stored truffe.lang choice wins over the browser languages', () => {
    const storage = window.localStorage;
    storage.setItem('truffe.lang', 'fr');
    expect(detectBootLang({ storage, languages: ['en-US'] })).toBe('fr');
    storage.setItem('truffe.lang', 'en');
    expect(detectBootLang({ storage, languages: ['fr-FR'] })).toBe('en');
    storage.setItem('truffe.lang', 'xx');
    expect(detectBootLang({ storage, languages: ['fr-FR'] })).toBe('fr');
    storage.clear();
  });

  it('[PLT-03] [PFR-020] [FR-033] without arguments it reads the real localStorage and navigator', () => {
    window.localStorage.setItem('truffe.lang', 'en');
    expect(detectBootLang()).toBe('en');
    window.localStorage.removeItem('truffe.lang');
    const spy = vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['de-DE']);
    expect(detectBootLang()).toBe('en');
    spy.mockReturnValue([]);
    vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('');
    expect(detectBootLang()).toBe('fr');
  });
});
