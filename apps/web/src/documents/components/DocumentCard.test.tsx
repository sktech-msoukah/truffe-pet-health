import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { type DocumentListItem } from '../../api/documents.ts';
import { doc, docId, PET, renderWithApp } from '../test-helpers.tsx';
import { DocumentCard } from './DocumentCard.tsx';

const item = (n: number, extra: Record<string, unknown> = {}): DocumentListItem =>
  doc(n, extra) as unknown as DocumentListItem;
const noop = (): void => undefined;

function card(
  value: DocumentListItem,
  props: Partial<Parameters<typeof DocumentCard>[0]> = {},
): ReturnType<typeof renderWithApp> {
  return renderWithApp(
    <ul>
      <DocumentCard
        item={value}
        petNames={['Rex']}
        dateText="28 Nov 2026"
        onUploadAgain={noop}
        onDismiss={noop}
        onRetryDelete={noop}
        {...props}
      />
    </ul>,
  );
}

// axe is slow on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

describe('DocumentCard', () => {
  it('[US-042] [FR-115] an available document links to the viewer, shows type, date and pet; axe clean', async () => {
    const { container } = await card(item(1, { thumbUrl: 'https://s3.example/thumb.webp' }));
    expect(screen.getByRole('link', { name: 'Open Document 1' })).toHaveAttribute(
      'href',
      `/app/documents/${docId(1)}`,
    );
    expect(screen.getByText('Invoice · 28 Nov 2026')).toBeInTheDocument();
    expect(screen.getByText('Rex')).toHaveAttribute('translate', 'no');
    // The thumbnail sits in a reserved box.
    expect(container.querySelector('.ui-aspect img')).toHaveAttribute('loading', 'lazy');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-042] [FR-115] [CL-03] a document without pet is an account document', async () => {
    await card(item(2, { petIds: [] }), { petNames: [] });
    expect(screen.getByText('No pet (account)')).toBeInTheDocument();
  });

  it('[US-042] [FR-114] [CL-04] a document being checked is not a link and says so', async () => {
    await card(item(3, { status: 'processing' }));
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Checking the file')).toBeInTheDocument();
  });

  it('[US-042] [FR-119] [CL-06] a rejected document shows the reason and "Upload again"', async () => {
    const onUploadAgain = vi.fn();
    const onDismiss = vi.fn();
    const rejected = item(4, { status: 'rejected', reason: 'too_many_pages', petIds: [PET] });
    await card(rejected, { onUploadAgain, onDismiss });
    expect(screen.getByText('This PDF has more than 20 pages')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Upload again' }));
    expect(onUploadAgain).toHaveBeenCalledWith(rejected);
    await userEvent.click(screen.getByRole('button', { name: 'Remove from the list' }));
    expect(onDismiss).toHaveBeenCalledWith(rejected);
  });

  it('[FR-118] [CL-11] a deleting document offers "Try again" and shows an action error', async () => {
    const onRetryDelete = vi.fn();
    const deleting = item(5, { status: 'deleting' });
    await card(deleting, {
      onRetryDelete,
      errorText: 'The document could not be deleted. Try again.',
    });
    expect(screen.getByText('Deletion in progress')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('could not be deleted');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetryDelete).toHaveBeenCalledWith(deleting);
  });
});
