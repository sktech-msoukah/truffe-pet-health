import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { CheckList, DiffBadge, DisclaimerBox } from './index.ts';

const STATUS_LABELS = {
  pass: 'Passed',
  fail: 'Failed',
  verify: 'To verify',
  nocount: 'Does not count',
  na: 'Not applicable',
} as const;

describe('009 design-system additions', () => {
  it('[FR-154] [NFR-022] CheckList renders a list; every status has a visible text label', async () => {
    const { container } = render(
      <CheckList
        label="Checks"
        items={[
          { id: 'a', status: 'pass', statusLabel: STATUS_LABELS.pass, text: 'Identification' },
          {
            id: 'b',
            status: 'fail',
            statusLabel: STATUS_LABELS.fail,
            text: 'Age at vaccination',
            details: <p>The pet was 10 weeks old.</p>,
          },
          { id: 'c', status: 'verify', statusLabel: STATUS_LABELS.verify, text: 'Titre' },
          { id: 'd', status: 'nocount', statusLabel: STATUS_LABELS.nocount, text: 'Booster 1' },
          { id: 'e', status: 'na', statusLabel: STATUS_LABELS.na, text: 'Waiting period' },
        ]}
      />,
    );
    const list = screen.getByRole('list', { name: 'Checks' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(5);
    for (const label of Object.values(STATUS_LABELS)) {
      expect(screen.getByText(label)).toBeVisible();
    }
    expect(items.map((li) => li.getAttribute('data-status'))).toEqual([
      'pass',
      'fail',
      'verify',
      'nocount',
      'na',
    ]);
    expect(screen.getByText('The pet was 10 weeks old.')).toBeVisible();
    expect(container.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(5);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-154] CheckList renders nothing but an empty list without items', () => {
    render(<CheckList label="Empty" items={[]} />);
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('[FR-154] [NFR-022] DisclaimerBox honours the heading level and names its landmark', async () => {
    const { container } = render(
      <div>
        <h1>Page</h1>
        <h2>Section</h2>
        <DisclaimerBox heading="Important" headingLevel={3}>
          <p>Informational only.</p>
        </DisclaimerBox>
      </div>,
    );
    const h = screen.getByRole('heading', { level: 3, name: 'Important' });
    const aside = screen.getByRole('complementary', { name: 'Important' });
    expect(aside).toContainElement(h);
    expect(screen.getByText('Informational only.')).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-154] DisclaimerBox defaults to level 2', () => {
    render(<DisclaimerBox heading="Notice">Text</DisclaimerBox>);
    expect(screen.getByRole('heading', { level: 2, name: 'Notice' })).toBeVisible();
  });

  it('[FR-154] [NFR-022] DiffBadge shows passed, failed and differs as text with a glyph', async () => {
    const { container } = render(
      <div>
        <DiffBadge result="passed" label="Passed" />
        <DiffBadge result="failed" label="Failed" />
        <DiffBadge result="differs" label="Differs from expected" />
      </div>,
    );
    expect(screen.getByText('Passed')).toBeVisible();
    expect(screen.getByText('Failed')).toBeVisible();
    expect(screen.getByText('Differs from expected')).toBeVisible();
    expect(container.querySelectorAll('[data-result]')).toHaveLength(3);
    expect(container.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(3);
    expect(await axe(container)).toHaveNoViolations();
  });
});
