// spec-590 t-35 (issue-3) — a pre-existing defect shared by every PromptButton surface
// (the milestone handoff box among them).
//
//   ac-54  the copy dialog traps focus: focus moves into it on open, Tab and Shift+Tab
//          cycle inside it, Escape closes it, and focus returns to the opener.

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD } from '@memex/shared';
import { PromptButton } from './PromptButton';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const CTX = {
  namespace: 'acme',
  memex: 'launchpad',
  handle: 'spec-7',
  title: 'A Spec',
  url: 'https://memex.ai/acme/launchpad/specs/spec-7',
};

const VERIFY_LABEL = BASE_SCAFFOLD.promptButtons.find((b) => b.id === 'verify-spec')!.label;
/** Finds the button form by its label ANYWHERE in its name, so the focus tests (ac-54)
 *  do not depend on the naming fix (ac-58). */
const OPENER = new RegExp(VERIFY_LABEL);

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});

/** The page around the button: focusable controls before and after it, so a Tab that
 *  leaves the dialog has somewhere on the page to land. */
function renderOnPage(button: React.ReactNode) {
  return render(
    <div>
      <button type="button">Before on the page</button>
      {button}
      <button type="button">After on the page</button>
    </div>,
  );
}

describe('PromptButton copy dialog traps focus (spec-590 ac-54)', () => {
  it('moves focus into the dialog on open, and Tab never leaves it', async () => {
    tagAc(AC(54));
    const user = userEvent.setup();
    renderOnPage(<PromptButton buttonId="verify-spec" context={CTX} />);

    await user.click(screen.getByRole('button', { name: OPENER }));
    const dialog = screen.getByRole('dialog', { name: `${VERIFY_LABEL} prompt` });
    expect(dialog.contains(document.activeElement)).toBe(true);

    // More presses than the dialog has controls: every stop must stay inside.
    const stops = within(dialog).getAllByRole('button').length;
    for (let i = 0; i < stops * 2 + 1; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });

  it('Shift+Tab from the first control wraps to the last one inside the dialog', async () => {
    tagAc(AC(54));
    const user = userEvent.setup();
    renderOnPage(<PromptButton buttonId="verify-spec" context={CTX} />);

    await user.click(screen.getByRole('button', { name: OPENER }));
    const dialog = screen.getByRole('dialog');
    const controls = within(dialog).getAllByRole('button');
    controls[0].focus();

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(controls[controls.length - 1]);
  });

  it('Escape closes the dialog and returns focus to the button that opened it', async () => {
    tagAc(AC(54));
    const user = userEvent.setup();
    renderOnPage(<PromptButton buttonId="verify-spec" context={CTX} />);

    const opener = screen.getByRole('button', { name: OPENER });
    await user.click(opener);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('the sentence form opens the same trapped dialog and gets focus back on close', async () => {
    tagAc(AC(54));
    const user = userEvent.setup();
    renderOnPage(
      <PromptButton buttonId="verify-spec" context={CTX} sentence="a prompt to verify this Spec." />,
    );

    const link = screen.getByRole('button', { name: /^Copy a prompt to verify this Spec\./ });
    await user.click(link);
    const dialog = screen.getByRole('dialog');
    const stops = within(dialog).getAllByRole('button').length;
    for (let i = 0; i < stops * 2 + 1; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }

    await user.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(link);
  });
});
