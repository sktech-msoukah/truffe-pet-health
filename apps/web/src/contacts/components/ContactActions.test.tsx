import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { renderRoute } from '../test-utils.tsx';
import { TapAction } from '../../components/ui/index.ts';
import { ContactActions } from './ContactActions.tsx';
import { mailtoHref } from './contact-utils.ts';

const CONTACT = {
  phone: '04 78 00 00 00',
  phoneE164: '+33478000000',
  email: 'clinique@example.org',
  address: '12 rue des Lilas\n69000 Lyon',
};

async function show(platform: 'ios' | 'android' | 'other', contact = CONTACT) {
  return renderRoute(<ContactActions contact={contact} platform={platform} />, '/', '/');
}

describe('ContactActions', () => {
  it('[US-058] [FR-175] (CL-16) call, email and maps hrefs; axe clean', async () => {
    const { container } = await show('other');
    expect(screen.getByRole('link', { name: /Call/ })).toHaveAttribute('href', 'tel:+33478000000');
    expect(screen.getByRole('link', { name: /Email/ })).toHaveAttribute(
      'href',
      'mailto:clinique@example.org',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['ios', 'maps://?q=12%20rue%20des%20Lilas%2C%2069000%20Lyon'],
    ['android', 'geo:0,0?q=12%20rue%20des%20Lilas%2C%2069000%20Lyon'],
    [
      'other',
      'https://www.openstreetmap.org/search?query=12%20rue%20des%20Lilas%2C%2069000%20Lyon',
    ],
  ] as const)('[FR-175] (CL-16) open in maps on %s', async (platform, href) => {
    await show(platform);
    const link = screen.getByRole('link', { name: /Open in maps/ });
    expect(link).toHaveAttribute('href', href);
    if (platform === 'other') {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    } else expect(link).not.toHaveAttribute('target');
  });

  it('[FR-175] shows only the actions the contact has, none without data', async () => {
    const { container } = await show('other', {
      phone: 'x',
      phoneE164: undefined as never,
      email: undefined as never,
      address: undefined as never,
    });
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.querySelector('ul')).toBeNull();
  });

  it('[US-058] [FR-175] L-2 the mailto is percent-encoded, and an address with a query is shown as text', async () => {
    await show('other', { ...CONTACT, email: 'jean dupont@example.org' });
    expect(screen.queryByRole('link', { name: /Email/ })).toBeNull();
    expect(mailtoHref('é@example.org')).toBe('mailto:%C3%A9@example.org');
    expect(mailtoHref('a@b.com?subject=x&body=y')).toBeUndefined();
    expect(mailtoHref('a@b.com#x')).toBeUndefined();
    expect(mailtoHref('a@b.com%0Abcc=x')).toBeUndefined();
  });

  it('[US-058] [FR-175] L-2 TapAction never links a mailto carrying a query', async () => {
    render(
      <TapAction icon="email" href="mailto:a@b.com?subject=x" label="Email" value="a@b.com" />,
    );
    expect(screen.queryByRole('link')).toBeNull();
  });
});
