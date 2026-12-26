import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithApp } from '../test-helpers.tsx';
import { DocumentStatus } from './DocumentStatus.tsx';

// axe is slow on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

describe('DocumentStatus', () => {
  it('[US-042] [FR-114] shows nothing for an available document', async () => {
    const { container } = await renderWithApp(<DocumentStatus status="available" />);
    expect(container.querySelector('.documents-status')).toBeNull();
  });

  it('[US-042] [FR-114] [CL-04] shows "Checking the file" as text', async () => {
    await renderWithApp(<DocumentStatus status="processing" />);
    expect(screen.getByText('Checking the file')).toBeInTheDocument();
  });

  it('[US-042] [FR-119] [CL-06] shows the rejection reason and the 7-day hint; axe clean', async () => {
    const { container } = await renderWithApp(
      <DocumentStatus status="rejected" reason="password_protected" />,
    );
    expect(screen.getByText('Rejected')).toBeInTheDocument();
    expect(
      screen.getByText('This PDF is password-protected: remove the password and upload it again'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('This file will be removed automatically in 7 days.'),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-042] [FR-119] [CL-05] shows the infected reason', async () => {
    await renderWithApp(<DocumentStatus status="rejected" reason="infected" />);
    expect(screen.getByText('This file contains a virus and was deleted')).toBeInTheDocument();
  });

  it('[FR-118] [CL-11] shows "Deletion in progress"', async () => {
    await renderWithApp(<DocumentStatus status="deleting" />);
    expect(screen.getByText('Deletion in progress')).toBeInTheDocument();
  });
});
