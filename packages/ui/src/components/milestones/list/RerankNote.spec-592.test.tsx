// spec-592 t-10 — the re-rank note's copy prompt (Design & UX § The re-rank follow-up).
//
//   ac-4   after a re-rank the note says the milestone's Specs have not moved and offers a
//          copy-ready prompt that asks an agent to reorder the boards to match.
//   ac-25  the button is the shared copy-prompt button, wired by id to the Scaffold's
//          `reorder-boards-after-rerank` node; the page holds no prompt prose.
//
// spec-697: a click copies one line, "Reorder the board to match the milestone order"; the
// card beside the link shows it, and Memex serves the agent the rule (and the Org's
// appends) for doing it. The page half (the note shows only after a re-rank that changed
// the order) is asserted in pages/Milestones.rerank.spec-592.test.tsx.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD, toButtonPrompt } from '@memex/shared';
import type { CopyPromptButtonProps } from '../../CopyPromptButton';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;

// The real button renders; its props are recorded so the wiring is asserted directly.
const seen = vi.hoisted(() => ({ props: null as unknown }));
vi.mock('../../CopyPromptButton', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../CopyPromptButton')>();
  return {
    CopyPromptButton: (props: CopyPromptButtonProps) => {
      seen.props = props;
      return actual.CopyPromptButton(props);
    },
  };
});

import { RerankNote, RERANK_PROMPT_BUTTON_ID } from './RerankNote';
import source from './RerankNote.tsx?raw';

const NOTE = { text: 'Only ms-4 moved. Its Specs keep their places on the boards.', handle: 'ms-4', position: 2 };
const LABEL = BASE_SCAFFOLD.promptButtons.find((b) => b.id === RERANK_PROMPT_BUTTON_ID)!.label;
const HANDOVER = 'copies a line to paste into a coding agent connected to Memex.';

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
    // The link's words are the node's label, naming the action; the handover sits outside it.
    const link = within(note).getByRole('button', { name: LABEL });
    expect(link).toHaveTextContent(new RegExp(`^${LABEL}$`));
    expect(LABEL).toBe('Reorder the boards to match');
    // std-34: the page names the handover, never an MCP step.
    expect(within(note).getByTestId('milestones-rerank-helper')).toHaveTextContent(HANDOVER);
    expect(note).not.toHaveTextContent(/spec\(|list\(|\bplace\b|MCP/);
  });

  it("wires the copy-prompt button to the Scaffold's node by id (ac-25)", () => {
    tagAc(AC(25));
    render(<RerankNote note={NOTE} onDismiss={() => {}} />);
    const props = seen.props as CopyPromptButtonProps;
    expect(props.buttonId).toBe(RERANK_PROMPT_BUTTON_ID);
    expect(BASE_SCAFFOLD.promptButtons.some((b) => b.id === props.buttonId)).toBe(true);
    expect(props.form).toBe('sentence');
  });

  it('inlines none of the prompt prose and writes no clipboard itself (std-23, ac-25)', () => {
    tagAc(AC(25));
    const node = BASE_SCAFFOLD.promptButtons.find((b) => b.id === RERANK_PROMPT_BUTTON_ID)!;
    expect(source).not.toContain('navigator.clipboard');
    expect(source).not.toContain(node.text);
  });

  it('copies the one line at once and shows it beside the link (ac-4, ac-25)', async () => {
    tagAc(AC(4));
    tagAc(AC(25));
    const user = userEvent.setup();
    const writeText = stubClipboard();
    render(<RerankNote note={NOTE} onDismiss={() => {}} />);

    await user.click(screen.getByRole('button', { name: LABEL }));
    const expected = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: RERANK_PROMPT_BUTTON_ID, context: {} })!;
    expect(expected).toBe('Reorder the board to match the milestone order');
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expected));
    expect(await screen.findByTestId('copy-prompt-line')).toHaveTextContent(expected);
    expect(screen.queryByRole('dialog')).toBeNull();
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
