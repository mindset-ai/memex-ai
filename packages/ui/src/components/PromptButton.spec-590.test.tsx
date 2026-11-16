// spec-590 fixes wave — two pre-existing defects shared by every PromptButton surface
// (the milestone handoff box among them).
//
//   ac-54 (t-35, issue-3)  the copy dialog traps focus: focus moves into it on open, Tab
//                          and Shift+Tab cycle inside it, Escape closes it, and focus
//                          returns to the opener.
//   ac-58 (t-39, issue-10) WCAG 2.5.3 Label in Name: each form's accessible name STARTS
//                          with the words it shows, so a voice-control user who says the
//                          visible label reaches the control. The label is still the
//                          Scaffold node's (std-23 invariant 2).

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

describe('PromptButton copy dialog keyboard edges (spec-590 ac-54, review L2/L5)', () => {
  it('Tab with focus outside the dialog (on body) goes to its first control, Shift+Tab to its last', async () => {
    tagAc(AC(54));
    const user = userEvent.setup();
    renderOnPage(<PromptButton buttonId="verify-spec" context={CTX} />);

    await user.click(screen.getByRole('button', { name: OPENER }));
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

  it("describes the dialog with std-23's copy-and-paste guidance, and keeps its name", async () => {
    tagAc(AC(54));
    const user = userEvent.setup();
    renderOnPage(<PromptButton buttonId="verify-spec" context={CTX} />);

    await user.click(screen.getByRole('button', { name: OPENER }));
    const dialog = screen.getByRole('dialog', { name: `${VERIFY_LABEL} prompt` });
    expect(dialog).toHaveAccessibleDescription(
      /Copy this prompt and paste it into a coding-agent session/,
    );
  });
});

describe('PromptButton accessible name starts with its visible label (spec-590 ac-58, WCAG 2.5.3)', () => {
  it('the button form is named "<node label>: show the prompt to copy into a coding agent"', () => {
    tagAc(AC(58));
    render(<PromptButton buttonId="verify-spec" context={CTX} />);

    const button = screen.getByRole('button', {
      name: `${VERIFY_LABEL}: show the prompt to copy into a coding agent`,
    });
    // The visible words are the node's label (std-23 invariant 2), and the name leads with them.
    expect(button).toHaveTextContent(VERIFY_LABEL);
    expect(button.getAttribute('aria-label')!.startsWith(button.textContent!.trim())).toBe(true);
  });

  it('holds for every Scaffold PromptButton node, not only one', () => {
    tagAc(AC(58));
    for (const node of BASE_SCAFFOLD.promptButtons) {
      const { unmount } = render(<PromptButton buttonId={node.id} context={CTX} />);
      const button = screen.getByRole('button');
      expect(button.textContent!.trim()).toBe(node.label);
      expect(button.getAttribute('aria-label')!.startsWith(node.label)).toBe(true);
      unmount();
    }
  });

  it('the sentence form with custom link words and no sentenceLabel is named from those words', () => {
    tagAc(AC(58));
    // Standard.tsx's attribution handoff is exactly this shape.
    render(
      <PromptButton
        buttonId="verify-spec"
        context={CTX}
        linkText="Attribute this Standard to a repo"
        sentence="by pasting this prompt into your coding agent."
      />,
    );
    const link = screen.getByRole('button', {
      name: 'Attribute this Standard to a repo by pasting this prompt into your coding agent.',
    });
    expect(link).toHaveTextContent('Attribute this Standard to a repo');
  });

  it('the sentence form keeps a sentenceLabel that already leads with the link words', () => {
    tagAc(AC(58));
    render(
      <PromptButton
        buttonId="verify-spec"
        context={CTX}
        linkText="Wire the AC tests"
        sentence="by copying this prompt."
        sentenceLabel="Wire the AC tests — copy this prompt into your coding agent."
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Wire the AC tests — copy this prompt into your coding agent.' }),
    ).toBeInTheDocument();
  });

  it('the sentence form leads a sentenceLabel that omits the link words with them', () => {
    tagAc(AC(58));
    render(
      <PromptButton
        buttonId="verify-spec"
        context={CTX}
        linkText="Wire the AC tests"
        sentence="by copying this prompt."
        sentenceLabel="Copy this prompt into your coding agent."
      />,
    );
    const link = screen.getByRole('button', { name: /^Wire the AC tests/ });
    expect(link.getAttribute('aria-label')).toContain('Copy this prompt into your coding agent.');
  });

  it('a non-string sentence with no sentenceLabel is named from the link words, then the node label', () => {
    tagAc(AC(58));
    render(
      <PromptButton
        buttonId="verify-spec"
        context={CTX}
        sentence={
          <>
            a prompt for <strong>this Spec</strong>.
          </>
        }
      />,
    );
    const link = screen.getByRole('button', { name: /^Copy\b/ });
    expect(link.getAttribute('aria-label')).toContain(VERIFY_LABEL);
  });
});

describe('PromptButton names: tooltip and separator (spec-590 ac-58, review L6/L7)', () => {
  it('sets a title only when the visible label is hidden', () => {
    tagAc(AC(58));
    const name = `${VERIFY_LABEL}: show the prompt to copy into a coding agent`;
    const { rerender } = render(<PromptButton buttonId="verify-spec" context={CTX} />);
    expect(screen.getByRole('button', { name })).not.toHaveAttribute('title');

    rerender(<PromptButton buttonId="verify-spec" context={CTX} showLabel={false} />);
    expect(screen.getByRole('button', { name })).toHaveAttribute('title', name);
  });

  it('puts missing link words in front with ": ", as the button form does', () => {
    tagAc(AC(58));
    render(
      <PromptButton
        buttonId="verify-spec"
        context={CTX}
        linkText="Wire the AC tests"
        sentence="by copying this prompt."
        sentenceLabel="Copy this prompt into your coding agent."
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Wire the AC tests: Copy this prompt into your coding agent.' }),
    ).toBeInTheDocument();
  });

  it('names a non-string sentence "<link words>: <node label>"', () => {
    tagAc(AC(58));
    render(
      <PromptButton
        buttonId="verify-spec"
        context={CTX}
        sentence={
          <>
            a prompt for <strong>this Spec</strong>.
          </>
        }
      />,
    );
    expect(screen.getByRole('button', { name: `Copy: ${VERIFY_LABEL}` })).toBeInTheDocument();
  });

  it('counts the link words as leading only at a word boundary', () => {
    tagAc(AC(58));
    // "Copying…" begins with the letters of "Copy" but not with the word.
    render(
      <PromptButton
        buttonId="verify-spec"
        context={CTX}
        sentence="this prompt."
        sentenceLabel="Copying this prompt is the handoff."
      />,
    );
    expect(screen.getByRole('button', { name: 'Copy: Copying this prompt is the handoff.' })).toBeInTheDocument();
  });
});
