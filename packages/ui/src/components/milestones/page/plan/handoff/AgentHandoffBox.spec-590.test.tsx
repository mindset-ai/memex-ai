// spec-590 t-16 — the coding-agent handoff box on the Plan view.
//
//   ac-41  the copy-prompt handoff (labelled by its node, "Copy prompt: find and draft the
//          Specs" since spec-608 t-9's plain copy) is
//          the existing <PromptButton>, wired to the
//          Scaffold's prompt_button node by id, with the milestone ref, tag and Memex
//          as its context and the Org's appends — no prompt text in the page.
//   ac-4   the copied prompt sends a coding agent to find the Specs that fit the
//          milestone and draft the missing ones.
// Plus: milestone.prompt_copied is tracked, with no props.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD, toButtonPrompt, type GuidanceBlock } from '@memex/shared';
import type { PromptButtonProps } from '../../../../PromptButton';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const track = vi.hoisted(() => vi.fn());
vi.mock('../../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

const org = vi.hoisted(() => ({ blocks: [] as unknown[] }));
vi.mock('../../../../../hooks/useOrgScaffoldBlocks', () => ({ useOrgScaffoldBlocks: () => org.blocks }));

// The real PromptButton renders; its props are recorded so the wiring is asserted directly.
const seen = vi.hoisted(() => ({ props: null as unknown }));
vi.mock('../../../../PromptButton', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../PromptButton')>();
  return {
    PromptButton: (props: PromptButtonProps) => {
      seen.props = props;
      return actual.PromptButton(props);
    },
  };
});

import { AgentHandoffBox, MILESTONE_PROMPT_BUTTON_ID } from './AgentHandoffBox';
import source from './AgentHandoffBox.tsx?raw';

// An Org append for this button (std-23's Org extension), as useOrgScaffoldBlocks returns it.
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

/** The button's name: the node's label first (std-23, WCAG 2.5.3), then PromptButton's own wording. */
// spec-608 t-9: the node names its own button form name (openName), opening with the label.
const OPEN = 'Copy prompt: find and draft the Specs with a coding agent';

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
  org.blocks = [];
});

// After userEvent.setup(), which installs its own clipboard stub.
function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return writeText;
}

describe('the coding-agent handoff box', () => {
  it("names what the box is for and offers the node's action, \"Copy prompt: find and draft the Specs\" (ac-41)", () => {
    tagAc(AC(41));
    renderBox();
    const box = screen.getByTestId('milestone-agent-handoff');
    expect(box).toHaveTextContent("Find and draft this milestone's Specs with a coding agent");
    const button = within(box).getByRole('button', { name: OPEN });
    expect(button).toHaveTextContent('Copy prompt: find and draft the Specs');
  });

  it("takes std-23's agent accent: a dashed agent box, the bold line, the explanation and an outline agent button (t-30 item 24, ac-4)", () => {
    tagAc(AC(4));
    tagAc(AC(41));
    renderBox();
    const box = screen.getByTestId('milestone-agent-handoff');
    expect(box.className).toContain('border-dashed');
    expect(box.className).toContain('border-agent/55');
    expect(box.className).toMatch(/bg-agent\//);
    // spec-608 t-9: the owner's plain copy.
    expect(box.querySelector('strong')).toHaveTextContent("Find and draft this milestone's Specs with a coding agent");
    expect(box).toHaveTextContent(
      'Copy this prompt into a coding agent connected to Memex. It reads the need and the code, finds the Specs that already exist, and drafts the ones still missing for you to review.',
    );
    const button = within(box).getByRole('button', { name: OPEN });
    expect(button.className).toContain('border-dashed');
    expect(button.className).toContain('text-agent');
    // The button form: no sentence trailing after it.
    expect(box).not.toHaveTextContent('to find the Specs that fit this milestone');
  });

  it("wires the PromptButton to the Scaffold's node by id, with the milestone's context and the Org's appends (ac-41)", () => {
    tagAc(AC(41));
    org.blocks = [ORG_BLOCK];
    renderBox();
    const props = seen.props as PromptButtonProps;
    expect(props.buttonId).toBe(MILESTONE_PROMPT_BUTTON_ID);
    expect(BASE_SCAFFOLD.promptButtons.some((b) => b.id === props.buttonId)).toBe(true);
    expect(props.context).toEqual(CONTEXT);
    expect(props.orgBlocks).toEqual([ORG_BLOCK]);
  });

  it('inlines none of the prompt prose and writes no clipboard itself (std-23, ac-41)', () => {
    tagAc(AC(41));
    const node = BASE_SCAFFOLD.promptButtons.find((b) => b.id === MILESTONE_PROMPT_BUTTON_ID)!;
    expect(source).not.toContain('navigator.clipboard');
    for (const line of node.text.split('\n').filter((l) => l.trim().length > 30)) {
      expect(source).not.toContain(line.trim());
    }
  });

  it('copies the composed prompt for this milestone, Org append included, and tracks the copy (ac-41, ac-4)', async () => {
    tagAc(AC(41));
    tagAc(AC(4));
    org.blocks = [ORG_BLOCK];
    const user = userEvent.setup();
    const writeText = stubClipboard();
    renderBox();

    await user.click(screen.getByRole('button', { name: OPEN }));
    const dialog = await screen.findByRole('dialog');
    const expected = toButtonPrompt({
      dataset: BASE_SCAFFOLD,
      buttonId: MILESTONE_PROMPT_BUTTON_ID,
      context: CONTEXT,
      orgBlocks: [ORG_BLOCK],
    })!;
    expect(dialog.querySelector('pre')!.textContent).toBe(expected);
    expect(expected).toContain(CONTEXT.milestoneRef);
    expect(expected).toContain(CONTEXT.tag);
    expect(expected).toContain('ORG: label new Specs with the team name.');
    expect(expected).toMatch(/draft a Spec for each missing piece/i);

    await user.click(within(dialog).getByRole('button', { name: 'Copy prompt' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expected));
    expect(track).toHaveBeenCalledWith('milestone.prompt_copied');
  });
});
