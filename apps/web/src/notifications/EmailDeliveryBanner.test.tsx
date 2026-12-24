import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderApp } from './notifications-test-utils.tsx';

const auth = vi.hoisted(() => {
  const value: { status: string; account?: { emailDeliveryIssue: boolean } } = {
    status: 'signedIn',
    account: { emailDeliveryIssue: true },
  };
  return { value };
});
vi.mock('../auth/AuthProvider.tsx', () => ({ useAuth: () => auth.value }));

import { EmailDeliveryBanner } from './EmailDeliveryBanner.tsx';

describe('EmailDeliveryBanner', () => {
  it('[US-039] [FR-105] shows the banner with a link to the email change when flagged', async () => {
    auth.value = { status: 'signedIn', account: { emailDeliveryIssue: true } };
    await renderApp(<EmailDeliveryBanner />);
    expect(
      screen.getByRole('status', { name: 'We cannot reach your email address' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Check my email address' })).toHaveAttribute(
      'href',
      '/app/settings/security',
    );
  });

  it('[US-039] [FR-105] renders nothing without the flag or when signed out', async () => {
    auth.value = { status: 'signedIn', account: { emailDeliveryIssue: false } };
    const first = await renderApp(<EmailDeliveryBanner />);
    expect(first.container).toBeEmptyDOMElement();
    first.unmount();
    auth.value = { status: 'signedOut' };
    const second = await renderApp(<EmailDeliveryBanner />);
    expect(second.container).toBeEmptyDOMElement();
  });
});
