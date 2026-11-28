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

  it('[PLT-03] [PFR-020] picks the boot language from navigator.languages, fr by default', () => {
    expect(detectBootLang({ languages: ['en-GB', 'fr'], language: 'en-GB' })).toBe('en');
    expect(detectBootLang({ languages: ['de-DE', 'fr-BE'], language: 'de-DE' })).toBe('fr');
    expect(detectBootLang({ languages: [], language: 'en-US' })).toBe('en');
    expect(detectBootLang({ languages: ['es'], language: 'es' })).toBe('fr');
  });
});
