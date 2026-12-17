// spec-590 ac-54 (t-35, issue-3): the prompt dialog traps focus. Focus moves into it on
// open, Tab and Shift+Tab cycle inside it, Escape closes it, and focus returns to the
// opener. spec-697 retired the dialog from the copy-prompt buttons; it stays for the
// in-app agent's refusal hand-off (MindsetAgentHost), so its keyboard contract is pinned
// here, on the dialog itself.

import { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { PromptDialog } from './PromptDialog';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});

/** The page around the dialog's opener: focusable controls before and after it, so a Tab
 *  that leaves the dialog has somewhere on the page to land. */
function Page() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button">Before on the page</button>
      <button type="button" onClick={() => setOpen(true)}>
        Hand off
      </button>
      <button type="button">After on the page</button>
      {open && <PromptDialog title="Hand off to the coding agent" prompt={'A long prompt\nover two lines'} onClose={() => setOpen(false)} />}
    </div>
  );
}

describe('PromptDialog traps focus (spec-590 ac-54)', () => {
  it('moves focus into the dialog on open, and Tab never leaves it', async () => {
    tagAc(AC(54));
    const user = userEvent.setup();
    render(<Page />);

    await user.click(screen.getByRole('button', { name: 'Hand off' }));
    const dialog = screen.getByRole('dialog', { name: 'Hand off to the coding agent' });
    expect(dialog.contains(document.activeElement)).toBe(true);

    const stops = within(dialog).getAllByRole('button').length;
    for (let i = 0; i < stops * 2 + 1; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });

  it('Shift+Tab from the first control wraps to the last one inside the dialog', async () => {
    tagAc(AC(54));
    const user = userEvent.setup();
    render(<Page />);

    await user.click(screen.getByRole('button', { name: 'Hand off' }));
    const dialog = screen.getByRole('dialog');
    const controls = within(dialog).getAllByRole('button');
    controls[0].focus();

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(controls[controls.length - 1]);
  });

  it('Escape closes the dialog and returns focus to the button that opened it', async () => {
    tagAc(AC(54));
    const user = userEvent.setup();
    render(<Page />);

    const opener = screen.getByRole('button', { name: 'Hand off' });
    await user.click(opener);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('Tab with focus outside the dialog (on body) goes to its first control, Shift+Tab to its last', async () => {
    tagAc(AC(54));
    const user = userEvent.setup();
    render(<Page />);

    await user.click(screen.getByRole('button', { name: 'Hand off' }));
    const dialog = screen.getByRole('dialog');
    const controls = within(dialog).getAllByRole('button');

    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    await user.tab();
    expect(document.activeElement).toBe(controls[0]);

    (document.activeElement as HTMLElement).blur();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(controls[controls.length - 1]);
  });

  it("is described by std-23's copy-and-paste guidance, and copies exactly the prompt", async () => {
    tagAc(AC(54));
    const user = userEvent.setup();
    // userEvent.setup() installs its own clipboard; ours goes on after it.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<Page />);

    await user.click(screen.getByRole('button', { name: 'Hand off' }));
    const dialog = screen.getByRole('dialog', { name: 'Hand off to the coding agent' });
    expect(dialog).toHaveAccessibleDescription(/Copy this prompt and paste it into a coding-agent session/);

    await user.click(within(dialog).getByRole('button', { name: 'Copy prompt' }));
    expect(writeText).toHaveBeenCalledWith('A long prompt\nover two lines');
  });
});
