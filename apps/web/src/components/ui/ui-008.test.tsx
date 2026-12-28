import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { SegmentedControl, TextAreaWithCounter, UsageGauge, codePointLength } from './index.ts';

function Field({ limit = 5 }: { limit?: number }): ReactElement {
  const [v, setV] = useState('');
  return (
    <TextAreaWithCounter
      label="Your message"
      value={v}
      onChange={setV}
      limit={limit}
      formatCounter={(n, max) => `${n} / ${max}`}
      overLimitMessage={`The limit is ${limit} characters`}
    />
  );
}

describe('008 design-system additions', () => {
  it('[FR-211] counts a surrogate pair as one character', () => {
    expect(codePointLength('a\u{1F43E}')).toBe(2);
    expect('\u{1F43E}'.length).toBe(2);
  });

  it('[FR-211] [NFR-022] counter updates, over-limit error is linked and accessible', async () => {
    const user = userEvent.setup();
    const { container } = render(<Field limit={3} />);
    const box = screen.getByRole('textbox', { name: 'Your message' });
    await user.type(box, '\u{1F43E}\u{1F43E}');
    expect(screen.getByText('2 / 3')).toBeVisible();
    expect(box).not.toHaveAttribute('aria-invalid');
    await user.type(box, 'abc');
    expect(screen.getByText('5 / 3')).toBeVisible();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('The limit is 3 characters');
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box.getAttribute('aria-describedby')).toContain(alert.id);
    expect(box.getAttribute('aria-describedby')).toContain(screen.getByText('5 / 3').id);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-148] [FR-149] [NFR-022] UsageGauge shows text for ok, warning and full states', async () => {
    const { container } = render(
      <div>
        <UsageGauge label="Spend A" value={0.12} max={0.2} valueText="USD 0.12 of 0.20 (60 %)" />
        <UsageGauge
          label="Spend B"
          value={0.18}
          max={0.2}
          valueText="USD 0.18 of 0.20 (90 %)"
          warningText="Close to the limit"
        />
        <UsageGauge
          label="Spend C"
          value={0.2}
          max={0.2}
          valueText="USD 0.20 of 0.20 (100 %)"
          fullText="Limit reached"
        />
      </div>,
    );
    expect(screen.getByText('USD 0.12 of 0.20 (60 %)')).toBeVisible();
    expect(screen.getByText('Close to the limit')).toBeVisible();
    expect(screen.getByText('Limit reached')).toBeVisible();
    expect(container.querySelectorAll('[data-level="ok"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-level="high"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-level="full"]')).toHaveLength(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-211] SegmentedControl serves as the 4-option category radio group', async () => {
    const user = userEvent.setup();
    function Cat(): ReactElement {
      const [v, setV] = useState('a');
      return (
        <SegmentedControl
          legend="Category"
          value={v}
          onChange={setV}
          options={[
            { value: 'a', label: 'Bug' },
            { value: 'b', label: 'Idea' },
            { value: 'c', label: 'Question' },
            { value: 'd', label: 'Other' },
          ]}
        />
      );
    }
    const { container } = render(<Cat />);
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    await user.click(screen.getByRole('radio', { name: /Other/ }));
    expect(screen.getByRole('radio', { name: /Other/ })).toBeChecked();
    expect(await axe(container)).toHaveNoViolations();
  });
});
