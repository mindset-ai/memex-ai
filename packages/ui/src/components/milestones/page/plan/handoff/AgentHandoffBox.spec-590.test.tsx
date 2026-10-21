// spec-590 t-16 — the coding-agent handoff box on the Plan view.
//
//   ac-41  "Copy prompt for a coding agent" is the existing <PromptButton>, wired to the
//          Scaffold's prompt_button node by id, with the milestone ref, tag and Memex
//          as its context — no prompt text in the page.
//   ac-4   the copied prompt sends a coding agent to find the Specs that fit the
//          milestone and draft the missing ones.
// Plus: milestone.prompt_copied is tracked, with no props.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD, toButtonPrompt } from '@memex/shared';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const track = vi.hoisted(() => vi.fn());
vi.mock('../../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

import { AgentHandoffBox, MILESTONE_PROMPT_BUTTON_ID } from './AgentHandoffBox';
import source from './AgentHandoffBox.tsx?raw';

const CONTEXT = {
  milestoneRef: 'acme/launchpad/milestones/ms-4',
  tag: 'milestone::spring-launch',
  memex: 'acme/launchpad',
};

function renderBox() {
  render(<AgentHandoffBox {...CONTEXT} />);
}

beforeEach(() => {
  track.mockReset();
});

// After userEvent.setup(), which installs its own clipboard stub.
function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return writeText;
}

describe('the coding-agent handoff box', () => {
  it('names who writes the missing Specs and offers "Copy prompt for a coding agent" (ac-41)', () => {
    tagAc(AC(41));
    renderBox();
    const box = screen.getByTestId('milestone-agent-handoff');
    expect(box).toHaveTextContent("Specs that don't exist yet are written by the people who build them");
    expect(within(box).getByRole('button', { name: /Copy prompt for a coding agent/ })).toBeInTheDocument();
  });

  it("is the existing PromptButton on the Scaffold's node, with no prompt prose in the page (ac-41)", () => {
    tagAc(AC(41));
    const node = BASE_SCAFFOLD.promptButtons.find((b) => b.id === MILESTONE_PROMPT_BUTTON_ID);
    expect(node, 'the box must wire a Scaffold prompt_button node by id').toBeTruthy();

    expect(source).toMatch(/from '..\/..\/..\/..\/PromptButton'/);
    expect(source).toContain('<PromptButton');
    expect(source).not.toContain('navigator.clipboard');
    // No line of the node's prompt prose is inlined in the component (std-23).
    for (const line of node!.text.split('\n').filter((l) => l.trim().length > 30)) {
      expect(source).not.toContain(line.trim());
    }
  });

  it('opens the copy dialog with the composed prompt for this milestone and tracks the copy (ac-41, ac-4)', async () => {
    tagAc(AC(41));
    tagAc(AC(4));
    const user = userEvent.setup();
    const writeText = stubClipboard();
    renderBox();

    await user.click(screen.getByRole('button', { name: /Copy prompt for a coding agent/ }));
    const dialog = await screen.findByRole('dialog');
    const expected = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: MILESTONE_PROMPT_BUTTON_ID, context: CONTEXT })!;
    expect(dialog.querySelector('pre')!.textContent).toBe(expected);
    expect(expected).toContain(CONTEXT.milestoneRef);
    expect(expected).toContain(CONTEXT.tag);
    expect(expected).toMatch(/draft a Spec for each missing piece/i);

    await user.click(within(dialog).getByRole('button', { name: 'Copy prompt' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expected));
    expect(track).toHaveBeenCalledWith('milestone.prompt_copied');
  });
});
