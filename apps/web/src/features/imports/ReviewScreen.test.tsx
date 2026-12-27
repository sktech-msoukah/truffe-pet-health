import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { ApiClientError } from '../../api/client.ts';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { ReviewScreen } from './ReviewScreen.tsx';
import {
  FILE2,
  IMPORT_ID,
  P1,
  PET,
  PET2,
  baseReview,
  createFakeApi,
  type FakeApi,
} from './review-test-helpers.ts';

vi.setConfig({ testTimeout: 30_000 });

const URL_ = `/app/imports/${IMPORT_ID}/review`;
const PATH = '/app/imports/:importId/review';
let fake: FakeApi;

function setup(review = baseReview()): FakeApi {
  const made = createFakeApi(review);
  fake = made.api;
  client.apiRequest.mockImplementation(made.mock);
  return fake;
}

const render = (): ReturnType<typeof renderWithApp> =>
  renderWithApp(<ReviewScreen />, { url: URL_, path: PATH });

const writes = (method: string, suffix: string): FakeApi['writes'] =>
  fake.writes.filter((w) => w.method === method && w.path.endsWith(suffix));

const batchRow = (container: HTMLElement): HTMLElement => {
  const row = container.querySelector<HTMLElement>(`[data-field="batch"]`);
  if (!row) throw new Error('no batch row');
  return row;
};

beforeEach(() => {
  client.apiRequest.mockReset();
});

describe('ReviewScreen', () => {
  it('[US-047] [FR-136] [FR-137] shows the page, the grouped proposals and "Not saved, to review"; axe clean, no inline style', async () => {
    setup();
    const { container } = await render();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Review the proposals' }),
    ).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'File 1, page 1 of 2' })).toHaveAttribute(
      'src',
      expect.stringContaining('p1.webp'),
    );
    expect(
      screen.getByRole('heading', { level: 2, name: 'Pet 1 (chip …123)' }),
    ).toBeInTheDocument();
    const cards = screen.getAllByRole('article');
    expect(cards).toHaveLength(3);
    expect(within(cards[0]!).getByText(/Not saved, to review/)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Document' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Proposals' })).toBeInTheDocument();
    expect(container.querySelector('[style]')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-047] [FR-138] [FR-144] accept stays disabled until the flagged field is checked, then saves the decision at once', async () => {
    setup();
    await render();
    const accept = await screen.findByRole('button', {
      name: 'Accept: Rabies vaccination, 2026-03-01',
    });
    expect(accept).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'I checked Batch number' }));
    await waitFor(() => {
      expect(writes('PATCH', `/proposals/${P1}`)[0]?.body).toEqual({ acknowledge: ['batch'] });
    });
    expect(writes('PATCH', `/proposals/${P1}`)[0]?.headers['if-match']).toBe('"v1"');
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Accept: Rabies vaccination, 2026-03-01' }),
      ).toBeEnabled();
    });
    await userEvent.click(
      screen.getByRole('button', { name: 'Accept: Rabies vaccination, 2026-03-01' }),
    );
    await waitFor(() => {
      expect(writes('PATCH', `/proposals/${P1}`)[1]?.body).toEqual({ decision: 'accepted' });
    });
    // The second patch carries the version answered by the first (no self-conflict).
    expect(writes('PATCH', `/proposals/${P1}`)[1]?.headers['if-match']).toBe('"v2"');
    expect(
      await screen.findByText(/Proposal accepted\. 2 proposals left to review\./),
    ).toBeInTheDocument();
  });

  it('[US-047] [FR-130] [FR-136] selecting a field shows its page, the SVG highlight (or "Location not available") and goes back to the field', async () => {
    setup();
    const { container } = await render();
    await screen.findByRole('img', { name: 'File 1, page 1 of 2' });
    // The batch value has no box: its page opens and the text says so.
    await userEvent.click(
      screen.getByRole('button', { name: 'Show on the document: File 2, page 1' }),
    );
    expect(await screen.findByRole('img', { name: 'File 2, page 1 of 1' })).toBeInTheDocument();
    const frame = screen.getByRole('region', { name: 'Source document' });
    expect(within(frame).getByText('Location not available')).toBeInTheDocument();
    // The product value has a box on file 1, page 1.
    await userEvent.click(
      screen.getAllByRole('button', { name: 'Show on the document: File 1, page 1' })[0]!,
    );
    const highlight = await screen.findByRole('img', {
      name: 'Highlighted location of the selected field',
    });
    const rect = highlight.querySelector('rect');
    expect(Number(rect?.getAttribute('x'))).toBeCloseTo(0.1);
    expect(Number(rect?.getAttribute('y'))).toBeCloseTo(0.2);
    expect(Number(rect?.getAttribute('width'))).toBeCloseTo(0.4);
    expect(Number(rect?.getAttribute('height'))).toBeCloseTo(0.1);
    expect(highlight).toHaveAttribute('viewBox', '0 0 1 1');
    expect(container.querySelector('[style]')).toBeNull();
    // "Back to the field" returns to the proposals and focuses the field.
    await userEvent.click(screen.getByRole('button', { name: 'Back to the field' }));
    await waitFor(() => {
      expect(document.activeElement).toHaveAttribute('data-field', 'product');
    });
  });

  it('[US-047] [FR-136] [NFR-022] pages over all files and zooms with the keys (CSS classes only)', async () => {
    setup();
    const { container } = await render();
    await screen.findByRole('img', { name: 'File 1, page 1 of 2' });
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByRole('img', { name: 'File 1, page 2 of 2' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByRole('img', { name: 'File 2, page 1 of 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    const zoomed = (): string => container.querySelector('[class*="ui-zoom--"]')?.className ?? '';
    expect(zoomed()).toBe('ui-zoom--100');
    screen.getByRole('region', { name: 'Source document' }).focus();
    await userEvent.keyboard('+');
    expect(zoomed()).toBe('ui-zoom--150');
    await userEvent.keyboard('0');
    expect(zoomed()).toBe('ui-zoom--100');
    await userEvent.keyboard('{PageUp}');
    expect(await screen.findByRole('img', { name: 'File 1, page 2 of 2' })).toBeInTheDocument();
  });

  it('[US-047] [FR-136] [FR-137] an expired page address (S3 403) fetches fresh addresses', async () => {
    const api = setup();
    await render();
    const img = await screen.findByRole('img', { name: 'File 1, page 1 of 2' });
    expect(api.pageCalls).toBe(1);
    fireEvent.error(img);
    await waitFor(() => {
      expect(api.pageCalls).toBeGreaterThan(1);
    });
  });

  it('[US-047] [FR-136] [NFR-022] keyboard-only review: arrows move between fields, Space checks, Enter edits and focus returns', async () => {
    setup();
    const { container } = await render();
    await screen.findByRole('img', { name: 'File 1, page 1 of 2' });
    const first = container.querySelector<HTMLElement>('[data-roving-row]');
    expect(first).toHaveAttribute('tabindex', '0');
    first?.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(batchRow(container));
    expect(batchRow(container)).toHaveAttribute('tabindex', '0');
    await userEvent.keyboard(' ');
    await waitFor(() => {
      expect(writes('PATCH', `/proposals/${P1}`)[0]?.body).toEqual({ acknowledge: ['batch'] });
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'I checked Batch number' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toHaveAttribute('data-field', 'date');
    await userEvent.keyboard('{Enter}');
    const input = await screen.findByRole('textbox', { name: 'Edit Date' });
    expect(input).toHaveFocus();
    await userEvent.clear(input);
    await userEvent.type(input, '2026-03-02{Enter}');
    await waitFor(() => {
      expect(writes('PATCH', `/proposals/${P1}`).at(-1)?.body).toEqual({
        edits: { date: '2026-03-02' },
      });
    });
    await waitFor(() => {
      expect(document.activeElement).toHaveAttribute('data-field', 'date');
    });
    expect(await screen.findAllByText('Edited by you')).not.toHaveLength(0);
  });

  it('[US-048] [FR-144] [NFR-034] a version conflict opens the conflict dialog with "Reload"', async () => {
    const api = setup();
    api.onProposalPatch = () =>
      new ApiClientError({
        status: 409,
        code: 'VERSION_CONFLICT',
        messageKey: 'errors.versionConflict',
        details: { current: { version: 5, fields: { batch: { value: 'L999' } } } },
      });
    await render();
    await screen.findByRole('img', { name: 'File 1, page 1 of 2' });
    await userEvent.click(screen.getByRole('button', { name: 'I checked Batch number' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('This record changed on another device')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Overwrite' })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('[US-048] [FR-132] [FR-144] assigning a group saves at once with the import version', async () => {
    setup();
    await render();
    const select = await screen.findByRole('combobox', { name: /Assign this group to/ });
    await userEvent.selectOptions(select, PET2);
    await waitFor(() => {
      expect(writes('PATCH', `/v1/imports/${IMPORT_ID}`)[0]?.body).toEqual({
        groups: [{ groupId: 'g1', assignment: { kind: 'pet', petId: PET2 } }],
      });
    });
    expect(writes('PATCH', `/v1/imports/${IMPORT_ID}`)[0]?.headers['if-match']).toBe('"v3"');
  });

  it('[US-048] [FR-132] an unresolved identification mismatch blocks the save until it is resolved', async () => {
    const review = baseReview();
    review.import.groups = [
      {
        ...review.import.groups![0]!,
        mismatch: { targetNumberSuffix: '123', documentNumberSuffix: '987', otherPetId: PET2 },
      },
    ];
    review.summary = { ...review.summary, undecided: 0, canConfirm: true };
    setup(review);
    await render();
    expect(
      (await screen.findAllByText('Resolve the number mismatch before confirming.')).length,
    ).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', { name: 'Resolve the mismatch' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign to Mina' }));
    await waitFor(() => {
      expect(writes('PATCH', `/v1/imports/${IMPORT_ID}`)[0]?.body).toEqual({
        groups: [{ groupId: 'g1', resolution: 'assign_other' }],
      });
    });
  });

  it('[US-047] [FR-139] "Accept all remaining" is offered only when the server allows it', async () => {
    const review = baseReview();
    review.summary = { ...review.summary, canAcceptAllRemaining: true, unacknowledgedFlags: 0 };
    const api = setup(review);
    await render();
    await userEvent.click(await screen.findByRole('button', { name: 'Accept all remaining' }));
    await waitFor(() => {
      expect(writes('POST', '/accept-remaining')).toHaveLength(1);
    });
    expect(writes('POST', '/accept-remaining')[0]?.headers['if-match']).toBe('"v3"');
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Accept all remaining' }),
      ).not.toBeInTheDocument();
    });
    expect(api.review.summary.undecided).toBe(0);
  });

  it('[US-047] [FR-139] without permission the "Accept all remaining" button is not shown', async () => {
    setup();
    await render();
    await screen.findByRole('img', { name: 'File 1, page 1 of 2' });
    expect(screen.queryByRole('button', { name: 'Accept all remaining' })).not.toBeInTheDocument();
    expect(screen.getByText('3 proposals left to review')).toBeInTheDocument();
  });

  function readyToSave(): FakeApi {
    const review = baseReview();
    review.proposals = review.proposals.map((p) => ({ ...p, decision: 'accepted' as const }));
    review.summary = {
      undecided: 0,
      unacknowledgedFlags: 0,
      canAcceptAllRemaining: false,
      canConfirm: true,
    };
    return setup(review);
  }

  it('[US-047] [FR-143] [FR-214] save is disabled until DISC-3 is ticked, then confirms and shows the result', async () => {
    readyToSave();
    await render();
    const save = await screen.findByRole('button', { name: 'Save to Rex’s record' });
    expect(save).toBeDisabled();
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: 'I confirm I have checked this information against my original documents.',
      }),
    );
    expect(save).toBeEnabled();
    await userEvent.click(save);
    expect(await screen.findByText('Your records are saved.')).toBeInTheDocument();
    expect(writes('POST', '/confirm')[0]?.body).toEqual({ disc3: true, keepOriginals: true });
    expect(writes('POST', '/confirm')[0]?.headers['idempotency-key']).toBeTruthy();
  });

  it('[US-047] [FR-214] a 202 answer is posted again until the server confirms (progress shown)', async () => {
    const api = readyToSave();
    api.onConfirm = (_body, post) =>
      post === 1
        ? { status: 'confirming', progress: { done: 1, total: 3 } }
        : { status: 'confirmed', createdRecords: 3 };
    await render();
    await userEvent.click(
      await screen.findByRole('checkbox', { name: /I confirm I have checked/ }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save to Rex’s record' }));
    expect(await screen.findByText('1 of 3 saved')).toBeInTheDocument();
    expect(
      await screen.findByText('Your records are saved.', {}, { timeout: 8000 }),
    ).toBeInTheDocument();
    expect(api.confirmPosts).toBe(2);
  });

  it('[US-047] [FR-134] a storage refusal offers to save without keeping the originals', async () => {
    const api = readyToSave();
    api.onConfirm = (_body, post) =>
      post === 1
        ? new ApiClientError({
            status: 409,
            code: 'LIMIT_REACHED',
            messageKey: 'errors.limitReached',
            details: { limit: 'storage_quota' },
          })
        : { status: 'confirmed' };
    await render();
    await userEvent.click(
      await screen.findByRole('checkbox', { name: /I confirm I have checked/ }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save to Rex’s record' }));
    expect(await screen.findByText(/Not enough storage to keep the originals/)).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'Turn off and save without the originals' }),
    );
    expect(await screen.findByText('Your records are saved.')).toBeInTheDocument();
    expect(writes('POST', '/confirm').map((w) => w.body)).toEqual([
      { disc3: true, keepOriginals: true },
      { disc3: true, keepOriginals: false },
    ]);
  });

  it('[US-048] [FR-142] [CL-33] a 409 pet_not_active shows the reassignment message (not "try again"), reloads the review and focuses the group; axe clean', async () => {
    const api = readyToSave();
    api.onConfirm = () =>
      new ApiClientError({
        status: 409,
        code: 'RESOURCE_READ_ONLY',
        messageKey: 'errors.readOnly',
        details: { reason: 'pet_not_active', groupId: 'g1' },
      });
    const { container } = await render();
    await userEvent.click(
      await screen.findByRole('checkbox', { name: /I confirm I have checked/ }),
    );
    const reviewGets = (): number =>
      client.apiRequest.mock.calls.filter(
        (c) => typeof c[0] === 'string' && c[0].endsWith('/review'),
      ).length;
    const before = reviewGets();
    await userEvent.click(screen.getByRole('button', { name: 'Save to Rex’s record' }));
    expect(
      await screen.findByText(
        'The target pet is archived or no longer exists. Assign the group to another pet.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/could not be saved/)).not.toBeInTheDocument();
    await waitFor(() => {
      expect(reviewGets()).toBeGreaterThan(before);
    });
    await waitFor(() => {
      expect(container.querySelector('[data-group-id="g1"]')).toHaveFocus();
    });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-047] [FR-139] a 409 proposal_written on autosave shows the "already saved, edit the record" message and reloads the review', async () => {
    const api = setup();
    api.onProposalPatch = () =>
      new ApiClientError({
        status: 409,
        code: 'RESOURCE_READ_ONLY',
        messageKey: 'errors.readOnly',
        details: { reason: 'proposal_written' },
      });
    await render();
    const reviewGets = (): number =>
      client.apiRequest.mock.calls.filter(
        (c) => typeof c[0] === 'string' && c[0].endsWith('/review'),
      ).length;
    const button = await screen.findByRole('button', { name: 'I checked Batch number' });
    const before = reviewGets();
    await userEvent.click(button);
    expect(
      await screen.findByText(
        'This proposal is already saved and cannot be edited here. Edit the record instead.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('The change could not be saved. Try again.')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(reviewGets()).toBeGreaterThan(before);
    });
  });

  it('[US-047] [FR-136] an import that is not ready shows a message and a link to its status', async () => {
    const review = baseReview();
    review.import.status = 'processing';
    setup(review);
    await render();
    expect(
      await screen.findByText('This import cannot be reviewed in its current state.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See the import status' })).toHaveAttribute(
      'href',
      `/app/imports/${IMPORT_ID}`,
    );
  });

  it('[US-047] [FR-134] an unknown or deleted import shows the "no longer available" message', async () => {
    setup();
    client.apiRequest.mockImplementation((path: string) =>
      path.endsWith('/review')
        ? Promise.reject(
            new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'errors.notFound' }),
          )
        : Promise.resolve(path.startsWith('/v1/pets') ? { items: [] } : undefined),
    );
    await render();
    expect(await screen.findByText('This import is no longer available.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the imports' })).toBeInTheDocument();
  });

  it('[US-047] [FR-136] R-15: ready_for_review with 0 proposals shows an empty state, manual entry and discard, no confirm; axe clean', async () => {
    const review = baseReview();
    review.proposals = [];
    review.summary = {
      undecided: 0,
      unacknowledgedFlags: 0,
      canAcceptAllRemaining: false,
      canConfirm: false,
    };
    setup(review);
    const { container } = await render();
    expect(
      await screen.findByRole('heading', { name: 'Nothing could be read' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Enter manually' })).toHaveAttribute(
      'href',
      `/app/pets/${PET}/records/new`,
    );
    expect(screen.queryByRole('button', { name: /^Save/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(screen.getByRole('button', { name: 'Discard the import' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete the import' }));
    await waitFor(() => {
      expect(writes('DELETE', `/v1/imports/${IMPORT_ID}`)).toHaveLength(1);
    });
    expect(writes('DELETE', `/v1/imports/${IMPORT_ID}`)[0]?.headers['if-match']).toBe('"v3"');
  });

  it('[US-047] [FR-136] R-15: a new-pet import links to /app/pets/new', async () => {
    const review = baseReview();
    review.proposals = [];
    review.import.target = { kind: 'new_pet' };
    setup(review);
    await render();
    expect(await screen.findByRole('link', { name: 'Enter manually' })).toHaveAttribute(
      'href',
      '/app/pets/new',
    );
  });

  it('[US-047] [NFR-022] the French screen is translated (axe clean)', async () => {
    setup();
    const { container } = await renderWithApp(<ReviewScreen />, {
      url: URL_,
      path: PATH,
      lng: 'fr',
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Vérifier les propositions' }),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    expect(FILE2).toBeTruthy();
  });
});
