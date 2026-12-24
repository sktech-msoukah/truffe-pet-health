import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { Menu } from './Menu.tsx';

function setup() {
  const a = vi.fn();
  const b = vi.fn();
  const c = vi.fn();
  const { container } = render(
    <main>
      <Menu
        label="Autres actions"
        items={[
          { id: 'a', label: 'Annuler le rappel', onSelect: a },
          { id: 'b', label: 'Indisponible', onSelect: b, disabled: true },
          { id: 'c', label: 'Supprimer', onSelect: c, danger: true },
        ]}
      />
    </main>,
  );
  return { a, b, c, container, button: screen.getByRole('button', { name: 'Autres actions' }) };
}

describe('Menu', () => {
  it('[FR-086] is closed by default with aria-haspopup and aria-expanded', () => {
    const { button } = setup();
    expect(button).toHaveAttribute('aria-haspopup', 'menu');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('[FR-086] opens on Enter, focuses the first item and skips disabled ones with arrows', async () => {
    const user = userEvent.setup();
    const { button } = setup();
    button.focus();
    await user.keyboard('{Enter}');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Annuler le rappel' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Supprimer' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Annuler le rappel' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('menuitem', { name: 'Supprimer' })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('menuitem', { name: 'Annuler le rappel' })).toHaveFocus();
  });

  it('[FR-086] ArrowUp on the button opens on the last item', async () => {
    const user = userEvent.setup();
    const { button } = setup();
    button.focus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Supprimer' })).toHaveFocus();
  });

  it('[NFR-022] Escape closes and returns focus to the button', async () => {
    const user = userEvent.setup();
    const { button } = setup();
    await user.click(button);
    await user.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
  });

  it('[FR-086] selecting an item calls it once and closes; disabled does nothing', async () => {
    const user = userEvent.setup();
    const { a, b, button } = setup();
    await user.click(button);
    await user.click(screen.getByRole('menuitem', { name: 'Indisponible' }));
    expect(b).not.toHaveBeenCalled();
    await user.click(screen.getByRole('menuitem', { name: 'Annuler le rappel' }));
    expect(a).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('[NFR-022] closes on Tab and on outside pointer down', async () => {
    const user = userEvent.setup();
    const { button } = setup();
    await user.click(button);
    await user.keyboard('{Tab}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    await user.click(document.body);
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('[NFR-022] has no axe violations, closed and open', async () => {
    const user = userEvent.setup();
    const { button, container } = setup();
    expect(await axe(container)).toHaveNoViolations();
    await user.click(button);
    expect(await axe(container)).toHaveNoViolations();
  });
});
