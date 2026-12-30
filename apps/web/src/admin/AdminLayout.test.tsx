import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithApp } from '../documents/test-helpers.tsx';
import { AdminLayout } from './AdminLayout.tsx';

describe('AdminLayout', () => {
  it('[US-072] [FR-211] [NFR-022] offers "Send feedback" in the back office navigation; axe clean', async () => {
    const { container } = await renderWithApp(
      <AdminLayout roles={['support']}>
        <p>Content</p>
      </AdminLayout>,
    );
    const nav = await screen.findByRole('navigation', { name: 'Administration' });
    expect(within(nav).getByRole('link', { name: 'Users' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'Send feedback' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-067] [US-072] navigation entries follow the capabilities', async () => {
    await renderWithApp(
      <AdminLayout roles={['admin']} capabilities={{ aiConfig: true, feedbackInbox: true }}>
        <p>Content</p>
      </AdminLayout>,
    );
    const nav = await screen.findByRole('navigation', { name: 'Administration' });
    expect(within(nav).getByRole('link', { name: 'AI configuration' })).toHaveAttribute(
      'href',
      '/admin/ai',
    );
    expect(within(nav).getByRole('link', { name: 'Feedback' })).toHaveAttribute(
      'href',
      '/admin/feedback',
    );
  });

  it('[US-067] without capabilities there is no AI configuration nor inbox entry', async () => {
    await renderWithApp(
      <AdminLayout roles={['support']}>
        <p>Content</p>
      </AdminLayout>,
    );
    const nav = await screen.findByRole('navigation', { name: 'Administration' });
    expect(within(nav).queryByRole('link', { name: 'AI configuration' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Feedback' })).not.toBeInTheDocument();
  });

  it('[FR-200] the Rules entry follows capabilities.rulesCatalog (support only: no entry)', async () => {
    const { unmount } = await renderWithApp(
      <AdminLayout roles={['rules-editor']} capabilities={{ rulesCatalog: true }}>
        <p>Content</p>
      </AdminLayout>,
    );
    const nav = await screen.findByRole('navigation', { name: 'Administration' });
    expect(within(nav).getByRole('link', { name: 'Rules' })).toHaveAttribute(
      'href',
      '/admin/rules',
    );
    unmount();
    await renderWithApp(
      <AdminLayout roles={['support']}>
        <p>Content</p>
      </AdminLayout>,
    );
    const other = await screen.findByRole('navigation', { name: 'Administration' });
    expect(within(other).queryByRole('link', { name: 'Rules' })).not.toBeInTheDocument();
  });
});
