// spec-590 t-15 — the ⋯ re-order menu every Milestones row carries (ac-45). It is the
// non-drag path, so every test here drives it with the keyboard only: no click, no
// pointer. t-17's Order of work reuses the same menu.

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { RowMoveMenu } from './RowMoveMenu';

const AC_45 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-45';

function renderMenu(props: Partial<Parameters<typeof RowMoveMenu>[0]> = {}) {
  const onMove = vi.fn();
  render(
    <div>
      <button type="button">before</button>
      <RowMoveMenu label="Re-order Northwind launch" canMoveUp canMoveDown onMove={onMove} {...props} />
      <button type="button">after</button>
    </div>,
  );
  return { onMove };
}

describe('spec-590 t-15: RowMoveMenu, keyboard only', () => {
  it('opens from the keyboard, focuses the first item, and moves with the arrow keys', async () => {
    tagAc(AC_45);
    const user = userEvent.setup();
    const { onMove } = renderMenu();

    await user.tab(); // "before"
    await user.tab(); // the ⋯ button
    const trigger = screen.getByRole('button', { name: 'Re-order Northwind launch' });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.keyboard('{Enter}');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Move to top', 'Move up', 'Move down']);
    expect(items[0]).toHaveFocus();

    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(items[2]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(items[0]).toHaveFocus(); // wraps
    await user.keyboard('{ArrowUp}');
    expect(items[2]).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(onMove).toHaveBeenCalledWith('down');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('each item names its own move', async () => {
    tagAc(AC_45);
    const user = userEvent.setup();
    const { onMove } = renderMenu();
    await user.tab();
    await user.tab();

    await user.keyboard('{Enter}{Enter}');
    expect(onMove).toHaveBeenLastCalledWith('top');
    await user.keyboard('{Enter}{ArrowDown}{Enter}');
    expect(onMove).toHaveBeenLastCalledWith('up');
    await user.keyboard(' {End} ');
    expect(onMove).toHaveBeenLastCalledWith('down');
    expect(onMove).toHaveBeenCalledTimes(3);
  });

  it('offers only the moves a row can make: no top/up for the first row, no down for the last', async () => {
    tagAc(AC_45);
    const user = userEvent.setup();
    renderMenu({ canMoveUp: false });
    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}');
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Move down']);
  });

  it('Escape closes the menu without moving and gives focus back to the button', async () => {
    tagAc(AC_45);
    const user = userEvent.setup();
    const { onMove } = renderMenu();
    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Re-order Northwind launch' })).toHaveFocus();
    expect(onMove).not.toHaveBeenCalled();
  });

  it('Tab out of an open menu closes it and moves on', async () => {
    tagAc(AC_45);
    const user = userEvent.setup();
    renderMenu();
    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}');
    await user.tab();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('Shift+Tab out of an open menu closes it and moves back from the button', async () => {
    tagAc(AC_45);
    const user = userEvent.setup();
    const { onMove } = renderMenu();
    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}{ArrowDown}');
    await user.tab({ shift: true });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Re-order Northwind launch' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: 'before' })).toHaveFocus();
    expect(onMove).not.toHaveBeenCalled();
  });

  it('Tab out of an open menu moves on to what follows the button', async () => {
    tagAc(AC_45);
    const user = userEvent.setup();
    renderMenu();
    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}');
    await user.tab();
    expect(screen.getByRole('button', { name: 'after' })).toHaveFocus();
  });

  it('renders nothing when the row can move neither way', () => {
    tagAc(AC_45);
    renderMenu({ canMoveUp: false, canMoveDown: false });
    expect(screen.queryByRole('button', { name: 'Re-order Northwind launch' })).not.toBeInTheDocument();
  });
});
