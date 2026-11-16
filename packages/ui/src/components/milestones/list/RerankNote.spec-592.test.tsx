// spec-592 t-10 — the re-rank note's Prompt Button (Design & UX § The re-rank follow-up).
//
//   ac-4   after a re-rank the note says the milestone's Specs have not moved and offers a
//          copy-ready prompt that asks an agent to reorder the boards to match.
//   ac-25  the button is the shared <PromptButton>, wired by id to the Scaffold's
//          `reorder-boards-after-rerank` node, with the Memex ref, the milestone's
//          canonical ref and its new position as context; the page holds no prompt prose.
//
// The page half (the note shows only after a re-rank that changed the order) is asserted
// in pages/Milestones.rerank.spec-592.test.tsx.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD, toButtonPrompt, type GuidanceBlock } from '@memex/shared';
import type { PromptButtonProps } from '../../PromptButton';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;

const org = vi.hoisted(() => ({ blocks: [] as unknown[] }));
vi.mock('../../../hooks/useOrgScaffoldBlocks', () => ({ useOrgScaffoldBlocks: () => org.blocks }));

// The real PromptButton renders; its props are recorded so the wiring is asserted directly.
const seen = vi.hoisted(() => ({ props: null as unknown }));
vi.mock('../../PromptButton', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../PromptButton')>();
  return {
    PromptButton: (props: PromptButtonProps) => {
      seen.props = props;
      return actual.PromptButton(props);
    },
  };
});

import { RerankNote, RERANK_PROMPT_BUTTON_ID } from './RerankNote';
import source from './RerankNote.tsx?raw';

const NOTE = { text: 'Only ms-4 moved. Its Specs keep their places on the boards.', handle: 'ms-4', position: 2 };
const CONTEXT = { memexRef: 'acme/launchpad', milestoneRef: 'acme/launchpad/milestones/ms-4', position: 2 };
// The sentence form: the link's own words first (WCAG 2.5.3), then the handover.
const OPEN = 'Copy prompt: reorder the boards to match. Paste it into a coding agent connected to Memex.';

const ORG_BLOCK = {
  kind: 'guidance_block',
  rationale: 'Team convention.',
  id: 'org-1',
  source: 'org',
  enabled: true,
  order: 1,
  text: 'ORG: keep hot fixes at the top of the board.',
  target: { button: RERANK_PROMPT_BUTTON_ID },
} as unknown as GuidanceBlock;

let previousPath = '/';
beforeEach(() => {
  seen.props = null;
  org.blocks = [];
  // The tenant comes from the address, as on every tenant page.
  previousPath = window.location.pathname;
  window.history.replaceState({}, '', '/acme/launchpad/milestones');
});
afterEach(() => {
  window.history.replaceState({}, '', previousPath);
});

// After userEvent.setup(), which installs its own clipboard stub.
function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return writeText;
}

describe('spec-592 t-10: the re-rank note', () => {
  it('says only the milestone moved and offers the node\'s action, with the handover as plain helper text (ac-4)', () => {
    tagAc(AC(4));
    render(<RerankNote note={NOTE} onDismiss={() => {}} />);
    const note = screen.getByTestId('milestones-rerank-note');
    expect(note).toHaveTextContent('Only ms-4 moved. Its Specs keep their places on the boards.');
    // The highlighted words are the action; the handover sits outside the link.
    const link = within(note).getByRole('button', { name: OPEN });
    expect(link).toHaveTextContent(/^Copy prompt: reorder the boards to match$/);
    // std-34: the page names the handover, never an MCP step.
    expect(within(note).getByTestId('milestones-rerank-helper')).toHaveTextContent(
      'Paste it into a coding agent connected to Memex.',
    );
    expect(note).not.toHaveTextContent(/spec\(|list\(|\bplace\b|MCP/);
  });

  it("wires the PromptButton to the Scaffold's node by id, with the Memex, the milestone's ref and its position (ac-25)", () => {
    tagAc(AC(25));
    org.blocks = [ORG_BLOCK];
    render(<RerankNote note={NOTE} onDismiss={() => {}} />);
    const props = seen.props as PromptButtonProps;
    expect(props.buttonId).toBe(RERANK_PROMPT_BUTTON_ID);
    expect(BASE_SCAFFOLD.promptButtons.some((b) => b.id === props.buttonId)).toBe(true);
    expect(props.context).toEqual(CONTEXT);
    expect(props.orgBlocks).toEqual([ORG_BLOCK]);
  });

  it('inlines none of the prompt prose and writes no clipboard itself (std-23, ac-25)', () => {
    tagAc(AC(25));
    const node = BASE_SCAFFOLD.promptButtons.find((b) => b.id === RERANK_PROMPT_BUTTON_ID)!;
    expect(source).not.toContain('navigator.clipboard');
    for (const line of node.text.split('\n').filter((l) => l.trim().length > 30)) {
      expect(source).not.toContain(line.trim());
    }
  });

  it('copies the composed prompt for this milestone and shows the usual confirmation (ac-4, ac-25)', async () => {
    tagAc(AC(4));
    tagAc(AC(25));
    org.blocks = [ORG_BLOCK];
    const user = userEvent.setup();
    const writeText = stubClipboard();
    render(<RerankNote note={NOTE} onDismiss={() => {}} />);

    await user.click(screen.getByRole('button', { name: OPEN }));
    const dialog = await screen.findByRole('dialog');
    // The dialog is titled by the node's label.
    expect(within(dialog).getByRole('heading')).toHaveTextContent(/^Reorder the boards to match prompt$/);
    const expected = toButtonPrompt({
      dataset: BASE_SCAFFOLD,
      buttonId: RERANK_PROMPT_BUTTON_ID,
      context: CONTEXT,
      orgBlocks: [ORG_BLOCK],
    })!;
    expect(dialog.querySelector('pre')!.textContent).toBe(expected);
    expect(expected).toContain('acme/launchpad/milestones/ms-4');
    expect(expected).toMatch(/moved to priority 2\b/);
    expect(expected).toContain('ORG: keep hot fixes at the top of the board.');

    await user.click(within(dialog).getByRole('button', { name: 'Copy prompt' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expected));
    expect(within(dialog).getByTestId('copy-confirmation')).toHaveTextContent('Copied.');
  });

  it('keeps its dismiss (ac-4)', async () => {
    tagAc(AC(4));
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(<RerankNote note={NOTE} onDismiss={onDismiss} />);
    await user.click(within(screen.getByTestId('milestones-rerank-note')).getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
