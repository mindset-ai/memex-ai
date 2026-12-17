// spec-697 dec-4: the one copy-prompt button and its card.
//
//   ac-2 / ac-9   a click copies at once; a card anchored to the button shows exactly the
//                 clipboard text; it closes on Escape, a press outside, a scroll, or another
//                 copy button; a refused copy keeps the card open with the line selected.
//   ac-3 / ac-10  the label is the Scaffold node's and names an action, with the >_ mark;
//                 focus stays on the button; one persistent status region announces
//                 "Copied: <line>"; a refused copy is an alert; no label is "Copy prompt".
//   spec-590 ac-58  the accessible name starts with the visible words (WCAG 2.5.3).

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD, toButtonPrompt, type GuidanceBlock } from '@memex/shared';
import { CopyPromptButton } from './CopyPromptButton';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-697/acs/ac-${n}`;
const AC590 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const labelOf = (id: string) => BASE_SCAFFOLD.promptButtons.find((b) => b.id === id)!.label;
const BUILD_CTX = { spec: 'spec-12' };
const BUILD_LINE = 'Build spec-12';

let writeText: ReturnType<typeof vi.fn>;

/** userEvent.setup() installs its own clipboard, so ours goes on after it. */
function stubClipboard(impl: () => Promise<void> = () => Promise.resolve()) {
  writeText = vi.fn(impl);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
}

function setup() {
  const user = userEvent.setup();
  stubClipboard();
  return user;
}

const card = () => screen.queryByTestId('copy-prompt-card');
const status = () => document.getElementById('copy-prompt-status');

beforeEach(() => stubClipboard());
afterEach(() => {
  vi.useRealTimers();
  window.getSelection()?.removeAllRanges();
});

describe('a click copies the line at once and shows exactly what was copied (ac-2, ac-9)', () => {
  it('writes the line on click, with no dialog first, and the card shows the same text', async () => {
    tagAc(AC(2));
    tagAc(AC(9));
    const user = setup();
    render(<CopyPromptButton buttonId="opening-build-handoff" context={BUILD_CTX} />);

    await user.click(screen.getByRole('button', { name: labelOf('opening-build-handoff') }));

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(BUILD_LINE);
    expect(screen.queryByRole('dialog')).toBeNull();
    const c = await screen.findByTestId('copy-prompt-card');
    expect(within(c).getByText('Copied. Paste this into your coding agent:')).toBeInTheDocument();
    expect(within(c).getByTestId('copy-prompt-line').textContent).toBe(writeText.mock.calls[0][0]);
    expect(within(c).getByText('Next time you can just type it.')).toBeInTheDocument();
  });

  it('copies toButtonPrompt only: the Org appends never reach the clipboard (ac-2)', async () => {
    tagAc(AC(2));
    const user = setup();
    render(<CopyPromptButton buttonId="spec-reopen" context={{ spec: 'spec-3' }} />);
    await user.click(screen.getByRole('button', { name: labelOf('spec-reopen') }));
    const expected = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: 'spec-reopen', context: { spec: 'spec-3' } });
    expect(writeText).toHaveBeenCalledWith(expected);
    expect(expected).toBe('Reopen spec-3');
    // The projection takes no Org blocks at all; one passed anyway is ignored.
    const withBlocks = toButtonPrompt({
      dataset: BASE_SCAFFOLD,
      buttonId: 'spec-reopen',
      context: { spec: 'spec-3' },
      orgBlocks: [{ text: 'ORG APPEND' } as unknown as GuidanceBlock],
    } as Parameters<typeof toButtonPrompt>[0]);
    expect(withBlocks).toBe(expected);
  });

  it('says to connect the agent first when it is known not to be connected', async () => {
    tagAc(AC(9));
    const user = setup();
    render(<CopyPromptButton buttonId="opening-build-handoff" context={BUILD_CTX} agentConnected={false} />);
    await user.click(screen.getByRole('button', { name: labelOf('opening-build-handoff') }));
    const c = await screen.findByTestId('copy-prompt-card');
    expect(within(c).getByText('Connect your coding agent first, then paste it there.')).toBeInTheDocument();
    expect(within(c).queryByText('Next time you can just type it.')).toBeNull();
  });

  it('the sentence form copies and shows the card the same way, anchored to the link', async () => {
    tagAc(AC(9));
    const user = setup();
    render(
      <CopyPromptButton
        buttonId="reorder-boards-after-rerank"
        context={{}}
        form="sentence"
        sentence="Paste it into a coding agent connected to Memex."
      />,
    );
    const link = screen.getByRole('button', { name: labelOf('reorder-boards-after-rerank') });
    await user.click(link);
    expect(writeText).toHaveBeenCalledWith('Reorder the board to match the milestone order');
    const c = await screen.findByTestId('copy-prompt-card');
    expect(link).toHaveAttribute('aria-describedby', c.id);
  });
});

describe('the card closes as described, one at a time (ac-9)', () => {
  it('closes on Escape', async () => {
    tagAc(AC(9));
    const user = setup();
    render(<CopyPromptButton buttonId="opening-build-handoff" context={BUILD_CTX} />);
    await user.click(screen.getByRole('button', { name: labelOf('opening-build-handoff') }));
    await screen.findByTestId('copy-prompt-card');
    await user.keyboard('{Escape}');
    expect(card()).toBeNull();
  });

  it('closes on a press outside, but not on a press inside the card', async () => {
    tagAc(AC(9));
    const user = setup();
    render(
      <div>
        <p>Elsewhere on the page</p>
        <CopyPromptButton buttonId="opening-build-handoff" context={BUILD_CTX} />
      </div>,
    );
    await user.click(screen.getByRole('button', { name: labelOf('opening-build-handoff') }));
    const c = await screen.findByTestId('copy-prompt-card');
    fireEvent.pointerDown(within(c).getByTestId('copy-prompt-line'));
    expect(card()).not.toBeNull();
    fireEvent.pointerDown(screen.getByText('Elsewhere on the page'));
    expect(card()).toBeNull();
  });

  it('closes on a scroll anywhere on the page', async () => {
    tagAc(AC(9));
    const user = setup();
    render(<CopyPromptButton buttonId="opening-build-handoff" context={BUILD_CTX} />);
    await user.click(screen.getByRole('button', { name: labelOf('opening-build-handoff') }));
    await screen.findByTestId('copy-prompt-card');
    fireEvent.scroll(document.body);
    expect(card()).toBeNull();
  });

  it("another copy button's click closes the first card: only one is ever open", async () => {
    tagAc(AC(9));
    const user = setup();
    render(
      <div>
        <CopyPromptButton buttonId="opening-build-handoff" context={BUILD_CTX} />
        <CopyPromptButton buttonId="spec-reopen" context={{ spec: 'spec-12' }} />
      </div>,
    );
    await user.click(screen.getByRole('button', { name: labelOf('opening-build-handoff') }));
    expect(await screen.findByTestId('copy-prompt-line')).toHaveTextContent(BUILD_LINE);

    await user.click(screen.getByRole('button', { name: labelOf('spec-reopen') }));
    await vi.waitFor(() => expect(screen.getAllByTestId('copy-prompt-card')).toHaveLength(1));
    expect(screen.getByTestId('copy-prompt-line')).toHaveTextContent('Reopen spec-12');
  });

  it('flips above the button when there is no room below, and stays inside the viewport', async () => {
    tagAc(AC(9));
    const user = setup();
    render(<CopyPromptButton buttonId="opening-build-handoff" context={BUILD_CTX} />);
    const trigger = screen.getByRole('button', { name: labelOf('opening-build-handoff') });
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    trigger.getBoundingClientRect = () => ({ top: vh - 40, bottom: vh - 10, left: vw - 20, right: vw, width: 20, height: 30, x: vw - 20, y: vh - 40, toJSON: () => ({}) });
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300);
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(120);
    try {
      await user.click(trigger);
      const c = await screen.findByTestId('copy-prompt-card');
      expect(parseFloat(c.style.top)).toBe(vh - 40 - 8 - 120);
      expect(parseFloat(c.style.left)).toBe(vw - 300 - 8);
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });
});

describe('focus and screen readers (ac-3, ac-10)', () => {
  it('keeps focus on the button, describes it by the card, and is no dialog', async () => {
    tagAc(AC(3));
    tagAc(AC(10));
    const user = setup();
    render(<CopyPromptButton buttonId="opening-build-handoff" context={BUILD_CTX} />);
    const trigger = screen.getByRole('button', { name: labelOf('opening-build-handoff') });
    await user.click(trigger);
    const c = await screen.findByTestId('copy-prompt-card');
    expect(document.activeElement).toBe(trigger);
    expect(trigger).toHaveAttribute('aria-describedby', c.id);
    expect(c).not.toHaveAttribute('role');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('announces "Copied: <line>" in one persistent status region, there before the copy', async () => {
    tagAc(AC(3));
    tagAc(AC(10));
    const user = setup();
    render(
      <div>
        <CopyPromptButton buttonId="opening-build-handoff" context={BUILD_CTX} />
        <CopyPromptButton buttonId="spec-reopen" context={{ spec: 'spec-12' }} />
      </div>,
    );
    const region = status();
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute('role', 'status');
    expect(document.querySelectorAll('#copy-prompt-status')).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: labelOf('opening-build-handoff') }));
    await vi.waitFor(() => expect(region!.textContent).toBe(`Copied: ${BUILD_LINE}`));
    await user.keyboard('{Escape}');
    // Closing the card leaves the region in place for the next announcement.
    expect(status()).toBe(region);
  });

  it('the label is the node label with the >_ mark, in every form, and names the action', () => {
    tagAc(AC(3));
    tagAc(AC(10));
    render(
      <div>
        <CopyPromptButton buttonId="verify-spec" context={{ spec: 'spec-1' }} />
        <CopyPromptButton buttonId="spec-update-text" context={{ spec: 'spec-1' }} form="mark" />
        <CopyPromptButton buttonId="bootstrap-standards" context={{ inMemex: '' }} form="sentence" sentence="and it captures your rules." />
        <CopyPromptButton buttonId="spec-fix-criterion" context={{ spec: 'spec-1', ac: 'ac-3', itemHandle: 'ac-3' }} form="mark" />
      </div>,
    );
    const buttons = screen.getAllByTestId('copy-prompt');
    expect(buttons.map((b) => b.textContent?.replace('>_', '').trim())).toEqual([
      labelOf('verify-spec'),
      labelOf('spec-update-text'),
      labelOf('bootstrap-standards'),
      'Fix ac-3',
    ]);
    // The mark: the terminal glyph on the button and sentence forms, ">_" on the mark form.
    expect(buttons[0].querySelector('svg')).not.toBeNull();
    expect(buttons[1].textContent).toContain('>_');
    expect(buttons[2].querySelector('svg')).not.toBeNull();
  });

  it('no live copy-prompt button is labelled "Copy prompt"', () => {
    tagAc(AC(10));
    const copyIds = BASE_SCAFFOLD.promptButtons
      .filter((b) => b.surfaces.some((s) => !['mcp-instructions', 'mcp-onboarding', 'opening-turn'].includes(s)))
      .map((b) => b.id);
    expect(copyIds.length).toBeGreaterThan(10);
    render(
      <div>
        {copyIds.map((id) => (
          <CopyPromptButton key={id} buttonId={id} context={{}} />
        ))}
      </div>,
    );
    for (const b of screen.getAllByTestId('copy-prompt')) {
      expect(b).not.toHaveAccessibleName(/^copy prompt/i);
      expect(b.textContent?.trim().toLowerCase()).not.toBe('copy prompt');
    }
  });

  it('the accessible name starts with the visible words (spec-590 ac-58, WCAG 2.5.3)', () => {
    tagAc(AC590(58));
    render(
      <div>
        <CopyPromptButton buttonId="plan-milestone-specs" context={{ ms: 'ms-2' }} variant="agent-outline" />
        <CopyPromptButton buttonId="set-outcome-measure" context={{ ms: 'ms-2' }} form="sentence" sentence="Your agent proposes them." />
      </div>,
    );
    const [button, link] = screen.getAllByTestId('copy-prompt');
    expect(button).toHaveAccessibleName(labelOf('plan-milestone-specs'));
    expect(link).toHaveAccessibleName(labelOf('set-outcome-measure'));
  });
});

describe('a refused copy keeps the card open with the line selected (ac-2, ac-3, ac-9, ac-10)', () => {
  it('alerts, never closes on a timer, and leaves the exact line selected', async () => {
    tagAc(AC(2));
    tagAc(AC(3));
    tagAc(AC(9));
    tagAc(AC(10));
    vi.useFakeTimers();
    stubClipboard(() => Promise.reject(new DOMException('Denied', 'NotAllowedError')));
    render(<CopyPromptButton buttonId="opening-build-handoff" context={BUILD_CTX} />);
    const trigger = screen.getByRole('button', { name: labelOf('opening-build-handoff') });
    trigger.focus();
    fireEvent.click(trigger);
    await act(async () => {
      await Promise.resolve();
    });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Your browser blocked the copy. It's selected: press Cmd+C or Ctrl+C");
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(card()).not.toBeNull();
    expect(screen.getByTestId('copy-prompt-line').textContent).toBe(BUILD_LINE);
    expect(window.getSelection()?.toString()).toBe(BUILD_LINE);
    expect(document.activeElement).toBe(trigger);
    // Nothing was copied, so nothing says it was.
    expect(status()?.textContent).toBe('');
  });

  it('a page with no clipboard API at all is a refusal too', async () => {
    tagAc(AC(9));
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    render(<CopyPromptButton buttonId="opening-build-handoff" context={BUILD_CTX} />);
    fireEvent.click(screen.getByRole('button', { name: labelOf('opening-build-handoff') }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByTestId('copy-prompt-line').textContent).toBe(BUILD_LINE);
  });
});
