import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { renderRoute } from '../test-utils.tsx';
import { ContactActions } from './ContactActions.tsx';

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
});
