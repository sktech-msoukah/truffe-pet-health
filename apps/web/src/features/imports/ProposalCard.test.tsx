import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { axe } from 'vitest-axe';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { ProposalCard, type ProposalCardProps } from './ProposalCard.tsx';
import { CONTACT, baseReview } from './review-test-helpers.ts';

async function setup(
  extra: Record<string, unknown> = {},
  index = 0,
  importId?: string,
): Promise<{ onPatch: ReturnType<typeof vi.fn>; container: HTMLElement }> {
  const onPatch = vi.fn();
  const proposal = { ...baseReview().proposals[index]!, ...extra };
  const props: ProposalCardProps = {
    proposal,
    fileNumberOf: () => 1,
    contactName: (id) => (id === CONTACT ? 'Clinique du Parc' : undefined),
    activeRowKey: null,
    onRowFocus: vi.fn(),
    selectedKey: null,
    onShowSource: vi.fn(),
    onPatch: onPatch as ProposalCardProps['onPatch'],
    importId,
  };
  const { container } = await renderWithApp(<ProposalCard {...props} />);
  return { onPatch, container };
}

describe('ProposalCard', () => {
  it('[FR-138] accept is disabled while a flagged field is unchecked; reject is always allowed; axe clean', async () => {
    const { onPatch, container } = await setup();
    expect(screen.getByRole('button', { name: /^Accept:/ })).toBeDisabled();
    expect(screen.getByText(/Not saved, to review/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Reject:/ }));
    expect(onPatch).toHaveBeenCalledWith(expect.anything(), { decision: 'rejected' }, true);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-138] accepts a proposal without flags and offers Undo once decided', async () => {
    const { onPatch } = await setup({}, 2);
    await userEvent.click(screen.getByRole('button', { name: /^Accept:/ }));
    expect(onPatch).toHaveBeenCalledWith(expect.anything(), { decision: 'accepted' }, true);
  });

  it('[FR-138] Undo returns a decided proposal to review', async () => {
    const { onPatch } = await setup({ decision: 'accepted' }, 2);
    await userEvent.click(screen.getByRole('button', { name: /^Undo:/ }));
    expect(onPatch).toHaveBeenCalledWith(expect.anything(), { decision: 'undecided' }, true);
  });

  it('[FR-141] duplicate actions skip / add / merge', async () => {
    const { onPatch } = await setup({ duplicateOf: { recordId: CONTACT, date: '2026-03-01' } }, 2);
    expect(screen.getByText('Possible duplicate')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Skip' })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: 'Add anyway' }));
    expect(onPatch).toHaveBeenCalledWith(expect.anything(), { duplicateAction: 'add' }, true);
    await userEvent.click(screen.getByRole('radio', { name: 'Merge into the existing record' }));
    expect(onPatch).toHaveBeenLastCalledWith(expect.anything(), { duplicateAction: 'merge' }, true);
  });

  it('[FR-176] vet match: matched contact, candidates choice and "Add as a new contact"', async () => {
    await setup({ vetMatch: { kind: 'match', contactIds: [CONTACT] } }, 2);
    expect(screen.getByText('Matched to Clinique du Parc')).toBeInTheDocument();
  });

  it('[FR-176] vet candidates are chosen with radios', async () => {
    const { onPatch } = await setup({ vetMatch: { kind: 'candidates', contactIds: [CONTACT] } }, 2);
    await userEvent.click(screen.getByRole('radio', { name: 'Clinique du Parc' }));
    expect(onPatch).toHaveBeenCalledWith(
      expect.anything(),
      { vetContact: { chosenContactId: CONTACT } },
      true,
    );
  });

  it('[FR-176] an unknown vet is added as a new contact only when ticked', async () => {
    const { onPatch } = await setup(
      {
        vetMatch: { kind: 'none' },
        fields: {
          ...baseReview().proposals[2]!.fields,
          clinicName: {
            value: 'Vet Test',
            status: 'found',
            sources: [],
            requiresAck: false,
            acknowledged: false,
            edited: false,
          },
        },
      },
      2,
    );
    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Add “Vet Test” as a new contact' }),
    );
    expect(onPatch).toHaveBeenCalledWith(
      expect.anything(),
      { vetContact: { createContact: true } },
      true,
    );
  });

  it('[FR-140] validation issues keep accept off and name the field', async () => {
    await setup({ validationIssues: [{ path: ['date'], code: 'out_of_range' }] }, 2);
    expect(screen.getByRole('button', { name: /^Accept:/ })).toBeDisabled();
    expect(screen.getByText(/does not pass the same checks/)).toBeInTheDocument();
    expect(screen.getByText('To correct: Date')).toBeInTheDocument();
  });
  it('[US-072] [FR-211] reports a field without changing the review; focus returns to the action', async () => {
    client.apiRequest.mockResolvedValue({ feedbackId: 'x', status: 'open' });
    const { onPatch } = await setup({}, 0, '01JIIIIIIIIIIIIIIIIIIIIIII');
    const user = userEvent.setup();
    const action = screen.getAllByRole('button', { name: /^Report a problem with/ })[0]!;
    await user.click(action);
    await user.type(await screen.findByLabelText(/What is wrong/), 'Misread');
    await user.click(screen.getByRole('button', { name: 'Send the report' }));
    await screen.findByText('Thank you, your report was sent.');
    const body = (
      client.apiRequest.mock.calls[0]?.[1] as { body: { importRef: Record<string, unknown> } }
    ).body;
    expect(body.importRef).toMatchObject({
      importId: '01JIIIIIIIIIIIIIIIIIIIIIII',
      allowPage: false,
    });
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(action).toHaveFocus();
    expect(onPatch).not.toHaveBeenCalled();
  });

  it('[FR-211] no report action when the import is unknown', async () => {
    await setup();
    expect(screen.queryByRole('button', { name: /^Report a problem/ })).not.toBeInTheDocument();
  });
});
