// spec-590 t-16 — the coding-agent handoff box on the Plan view.
//
//   ac-41  the copy-prompt handoff (labelled by its node, "Find and draft the Specs") is
//          the shared copy-prompt button, wired to the Scaffold's prompt_button node by
//          id — no prompt text in the page.
//   ac-4   the copied prompt sends a coding agent to find the Specs that fit the
//          milestone and draft the missing ones.
// Plus: milestone.prompt_copied is tracked, with no props.
//
// spec-697: the clipboard carries one line, "Plan the Specs for ms-N". The procedure, with
// the Org's appends, is what Memex serves the agent for the milestone's prompt
// (toButtonProcedure); the milestone's ref, tag and Memex are still passed for it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD, toButtonPrompt, toButtonProcedure, type GuidanceBlock } from '@memex/shared';
import type { CopyPromptButtonProps } from '../../../../CopyPromptButton';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const track = vi.hoisted(() => vi.fn());
vi.mock('../../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

// The real button renders; its props are recorded so the wiring is asserted directly.
const seen = vi.hoisted(() => ({ props: null as unknown }));
vi.mock('../../../../CopyPromptButton', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../CopyPromptButton')>();
  return {
    CopyPromptButton: (props: CopyPromptButtonProps) => {
      seen.props = props;
      return actual.CopyPromptButton(props);
    },
  };
});

import { AgentHandoffBox, MILESTONE_PROMPT_BUTTON_ID } from './AgentHandoffBox';
import source from './AgentHandoffBox.tsx?raw';

// An Org append for this button (std-23's Org extension).
const ORG_BLOCK = {
  kind: 'guidance_block',
  rationale: 'Team convention.',
  id: 'org-1',
  source: 'org',
  enabled: true,
  order: 1,
  text: 'ORG: label new Specs with the team name.',
  target: { button: MILESTONE_PROMPT_BUTTON_ID },
} as unknown as GuidanceBlock;

const LABEL = BASE_SCAFFOLD.promptButtons.find((b) => b.id === MILESTONE_PROMPT_BUTTON_ID)!.label;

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
  seen.props = null;
});

// After userEvent.setup(), which installs its own clipboard stub.
function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return writeText;
}

describe('the coding-agent handoff box', () => {
  it("names what the box is for and offers the node's action, \"Find and draft the Specs\" (ac-41)", () => {
    tagAc(AC(41));
    renderBox();
    const box = screen.getByTestId('milestone-agent-handoff');
    expect(box).toHaveTextContent("Find and draft this milestone's Specs with a coding agent");
    expect(LABEL).toBe('Find and draft the Specs');
    const button = within(box).getByRole('button', { name: LABEL });
    expect(button).toHaveTextContent(LABEL);
  });

  it("takes std-23's agent accent: a dashed agent box, the bold line, the explanation and an outline agent button (t-30 item 24, ac-4)", () => {
    tagAc(AC(4));
    tagAc(AC(41));
    renderBox();
    const box = screen.getByTestId('milestone-agent-handoff');
    expect(box.className).toContain('border-dashed');
    expect(box.className).toContain('border-agent/55');
    expect(box.className).toMatch(/bg-agent\//);
    expect(box.querySelector('strong')).toHaveTextContent("Find and draft this milestone's Specs with a coding agent");
    expect(box).toHaveTextContent(
      'The button copies one line for a coding agent connected to Memex. The agent reads the need and the code, finds the Specs that already exist, and drafts the ones still missing for you to review.',
    );
    const button = within(box).getByRole('button', { name: LABEL });
    expect(button.className).toContain('border-dashed');
    expect(button.className).toContain('text-agent');
  });

  it("wires the copy-prompt button to the Scaffold's node by id, with the milestone and its server context (ac-41)", () => {
    tagAc(AC(41));
    renderBox();
    const props = seen.props as CopyPromptButtonProps;
    expect(props.buttonId).toBe(MILESTONE_PROMPT_BUTTON_ID);
    expect(BASE_SCAFFOLD.promptButtons.some((b) => b.id === props.buttonId)).toBe(true);
    expect(props.context).toEqual({ ms: 'ms-4', ...CONTEXT });
    expect(props.variant).toBe('agent-outline');
  });

  it('inlines none of the prompt prose and writes no clipboard itself (std-23, ac-41)', () => {
    tagAc(AC(41));
    const node = BASE_SCAFFOLD.promptButtons.find((b) => b.id === MILESTONE_PROMPT_BUTTON_ID)!;
    expect(source).not.toContain('navigator.clipboard');
    for (const line of node.text.split('\n').filter((l) => l.trim().length > 30)) {
      expect(source).not.toContain(line.trim());
    }
  });

  it('copies the one line for this milestone at once and tracks the copy; the procedure reaches the agent (ac-41, ac-4)', async () => {
    tagAc(AC(41));
    tagAc(AC(4));
    const user = userEvent.setup();
    const writeText = stubClipboard();
    renderBox();

    await user.click(screen.getByRole('button', { name: LABEL }));
    const expected = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: MILESTONE_PROMPT_BUTTON_ID, context: { ms: 'ms-4' } })!;
    expect(expected).toBe('Plan the Specs for ms-4');
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expected));
    expect(await screen.findByTestId('copy-prompt-line')).toHaveTextContent(expected);
    expect(track).toHaveBeenCalledWith('milestone.prompt_copied');

    // What the agent reads when it fetches the milestone's prompt: the procedure, filled
    // with the same context, Org appends included.
    const procedure = toButtonProcedure({
      dataset: BASE_SCAFFOLD,
      buttonId: MILESTONE_PROMPT_BUTTON_ID,
      context: CONTEXT,
      orgBlocks: [ORG_BLOCK],
    })!;
    expect(procedure).toContain(CONTEXT.milestoneRef);
    expect(procedure).toContain(CONTEXT.tag);
    expect(procedure).toContain('ORG: label new Specs with the team name.');
    expect(procedure).toMatch(/draft a Spec for each missing piece/i);
  });
});
