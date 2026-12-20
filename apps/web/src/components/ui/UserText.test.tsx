import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { UserText } from './UserText.tsx';

describe('UserText', () => {
  it('[FR-036] [US-015] renders the text as is with translate="no"', () => {
    render(<UserText>Truffe de Papa</UserText>);
    const el = screen.getByText('Truffe de Papa');
    expect(el).toHaveAttribute('translate', 'no');
    expect(el.tagName).toBe('SPAN');
  });

  it('[FR-036] never resolves the text through i18n, even if it looks like a key', async () => {
    const i18n = (await import('i18next')).default;
    const spy = vi.spyOn(i18n, 't');
    render(<UserText>nav.home</UserText>);
    expect(screen.getByText('nav.home')).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('[FR-036] supports a custom element and class', () => {
    render(
      <UserText as="p" className="x">
        Rex
      </UserText>,
    );
    const el = screen.getByText('Rex');
    expect(el.tagName).toBe('P');
    expect(el).toHaveClass('x');
    expect(el).toHaveAttribute('translate', 'no');
  });

  it('[FR-036] [NFR-022] has no axe violations', async () => {
    const { container } = render(<UserText as="p">Rex</UserText>);
    expect(await axe(container)).toHaveNoViolations();
  });
});
