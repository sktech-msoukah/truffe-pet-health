import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../../i18n/index.ts';
import { OriginLine } from './OriginLine.tsx';

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';

async function show(origin: Parameters<typeof OriginLine>[0]['origin'], lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  const client = new QueryClient();
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <OriginLine
            origin={origin}
            createdAt="2026-11-28T10:00:00Z"
            updatedAt="2026-11-29T10:00:00Z"
            petId={PET}
          />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe('OriginLine', () => {
  it('[US-030] [FR-081] [CL-13] a manual record shows "Entered by you" with both dates', async () => {
    const { container } = await show({ type: 'manual' });
    const text = container.textContent ?? '';
    expect(text).toContain('Entered by you');
    expect(text).toMatch(/created .*2026/);
    expect(text).toMatch(/modified .*2026/);
    expect(screen.queryByRole('link')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-030] [FR-081] [CL-13] an AI import shows the confirmation date and the source link when it exists', async () => {
    await show({
      type: 'ai-import',
      importId: '01JAAAAAAAAAAAAAAAAAAAAA01',
      confirmedAt: '2026-11-28T09:00:00Z',
      sourceDocumentId: '01JAAAAAAAAAAAAAAAAAAAAA02',
    });
    expect(screen.getByText(/Imported with AI, confirmed by you on/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'View source document' });
    expect(link).toHaveAttribute('href', `/app/pets/${PET}/documents/01JAAAAAAAAAAAAAAAAAAAAA02`);
  });

  it('[US-030] [FR-081] [CL-13] an AI import without a document link shows no link; French wording', async () => {
    await show({ type: 'ai-import', confirmedAt: '2026-11-28T09:00:00Z' }, 'fr');
    expect(screen.getByText(/Importé avec l’IA|Importée avec l’IA|IA/)).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('[US-050] [FR-150] [CL-08] an AI import without confirmedAt uses createdAt, never an empty date (EN)', async () => {
    const { container } = await show({ type: 'ai-import' });
    const text = container.textContent ?? '';
    expect(text).toMatch(/Imported with AI, confirmed by you on \S.*2026/);
    expect(text).not.toMatch(/confirmed by you on\s*\.?\s*$/);
    expect(screen.queryByRole('link')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-050] [FR-150] [CL-08] an AI import without confirmedAt uses createdAt, never an empty date (FR)', async () => {
    const { container } = await show({ type: 'ai-import' }, 'fr');
    const text = container.textContent ?? '';
    expect(text).toMatch(/Importé avec l’IA, confirmé par vous le \S.*2026/);
    expect(await axe(container)).toHaveNoViolations();
  });
});
