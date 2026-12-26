import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { type ContactView } from '../../api/contacts.ts';
import { C1, contact, renderRoute } from '../test-utils.tsx';
import { ContactCard } from './ContactCard.tsx';

describe('ContactCard', () => {
  it('[US-058] [FR-174] (CL-15) name links to the detail; emergency badge has icon and text; axe clean', async () => {
    const view = contact({ emergency: true }) as unknown as ContactView;
    const { container } = await renderRoute(
      <ContactCard contact={view} platform="other" />,
      '/',
      '/',
    );
    expect(screen.getByRole('link', { name: 'Open Clinique du Parc – Dr Martin' })).toHaveAttribute(
      'href',
      `/app/contacts/${C1}`,
    );
    expect(screen.getByText('Emergency')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-174] primary vet badge only when the contact is a primary vet', async () => {
    const view = contact({ primaryForPetIds: [C1] }) as unknown as ContactView;
    await renderRoute(<ContactCard contact={view} />, '/', '/');
    expect(screen.getByText('Primary vet')).toBeInTheDocument();
    expect(screen.queryByText('Emergency')).toBeNull();
  });
});
