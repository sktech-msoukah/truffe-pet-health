import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initI18n } from '../i18n/index.ts';
import { loadReportsI18n } from './i18n.ts';
import { canShareFile, shareFile, summaryFile } from './share.ts';
import { SummaryResult } from './SummaryResult.tsx';

const blob = new Blob(['%PDF-1.7'], { type: 'application/pdf' });
const fileName = 'truffe-rex-2027-01-01.pdf';
let i18n: Awaited<ReturnType<typeof initI18n>>;

function setNavigator(share?: unknown, canShare?: unknown): void {
  Object.defineProperty(navigator, 'share', { value: share, configurable: true });
  Object.defineProperty(navigator, 'canShare', { value: canShare, configurable: true });
}

function renderResult(): void {
  render(
    <I18nextProvider i18n={i18n}>
      <SummaryResult blob={blob} fileName={fileName} onChangeOptions={vi.fn()} />
    </I18nextProvider>,
  );
}

beforeAll(async () => {
  i18n = await initI18n({ lng: 'en' });
  await loadReportsI18n();
});

const revoke = vi.fn();
beforeEach(() => {
  revoke.mockClear();
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = revoke;
});

afterEach(() => {
  cleanup();
  setNavigator(undefined, undefined);
});

describe('SummaryResult [US-059] [FR-180] [NFR-024]', () => {
  it('[FR-180] offers the download with the CL-09 file name and no Share without canShare', () => {
    setNavigator(undefined, undefined);
    renderResult();
    const link = screen.getByRole('link', { name: 'Download' });
    expect(link).toHaveAttribute('download', fileName);
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
  });

  it('[FR-180] hides Share when canShare refuses files', () => {
    setNavigator(
      vi.fn(),
      vi.fn(() => false),
    );
    renderResult();
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
  });

  it('[FR-180] shares the PDF file in the click when canShare accepts files', async () => {
    const share = vi.fn(() => Promise.resolve());
    setNavigator(
      share,
      vi.fn(() => true),
    );
    renderResult();
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(share).toHaveBeenCalledTimes(1);
    const arg = (share.mock.calls[0] as unknown as [{ files: File[] }])[0];
    expect(arg.files[0]?.name).toBe(fileName);
    expect(arg.files[0]?.type).toBe('application/pdf');
    expect(await screen.findByText('The document has been shared.')).toBeInTheDocument();
  });

  it('[FR-180] ignores AbortError silently', async () => {
    const share = vi.fn(() => Promise.reject(new DOMException('x', 'AbortError')));
    setNavigator(
      share,
      vi.fn(() => true),
    );
    renderResult();
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Share' })).toBeEnabled();
    });
    expect(document.querySelector('.reports-result__note')).toHaveTextContent('');
  });

  it('[FR-180] words a failed share and keeps the download', async () => {
    setNavigator(
      vi.fn(() => Promise.reject(new Error('boom'))),
      vi.fn(() => true),
    );
    renderResult();
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(await screen.findByText(/Sharing did not complete/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download' })).toBeInTheDocument();
  });

  it('[NFR-024] announces the download and revokes the blob URL on unmount', async () => {
    const view = render(
      <I18nextProvider i18n={i18n}>
        <SummaryResult blob={blob} fileName={fileName} onChangeOptions={vi.fn()} />
      </I18nextProvider>,
    );
    await userEvent.click(screen.getByRole('link', { name: 'Download' }));
    expect(document.querySelector('.reports-result__note')).toHaveTextContent(
      'The document has been downloaded.',
    );
    view.unmount();
    expect(revoke).toHaveBeenCalledWith('blob:x');
  });
});

describe('share helpers [FR-180]', () => {
  it('canShareFile is false without the API and survives a throwing canShare', () => {
    const file = summaryFile(blob, fileName);
    setNavigator(undefined, undefined);
    expect(canShareFile(file)).toBe(false);
    setNavigator(vi.fn(), () => {
      throw new Error('x');
    });
    expect(canShareFile(file)).toBe(false);
  });

  it('shareFile maps outcomes', async () => {
    const file = summaryFile(blob, fileName);
    setNavigator(
      vi.fn(() => Promise.resolve()),
      undefined,
    );
    expect(await shareFile(file, 't')).toBe('shared');
    setNavigator(
      vi.fn(() => Promise.reject(new DOMException('x', 'AbortError'))),
      undefined,
    );
    expect(await shareFile(file, 't')).toBe('cancelled');
    setNavigator(
      vi.fn(() => Promise.reject(new Error('x'))),
      undefined,
    );
    expect(await shareFile(file, 't')).toBe('failed');
  });
});
