// spec-592 t-10 — the re-rank follow-up's Prompt Button (Design & UX § The re-rank
// follow-up; Architecture § The re-rank Prompt Button).
//
// The Scaffold half of ac-25: the prompt is a `prompt_button` node in the Scaffold
// (std-23), never inline in the page, offered on the re-rank note. spec-697 made it one
// line in the person's voice ("Reorder the board to match the milestone order"). The
// board-reorder rule the long prompt carried (read the milestones in priority order and
// the board, group not-Done Specs by milestone order, propose and wait, place with
// after/before/top and never a position or key, never change a milestone's rank) is
// served by the MCP server and pinned beside it. The page half (the note renders the
// copy button by id) is asserted beside the note, in
// packages/ui/src/components/milestones/list/RerankNote.spec-592.test.tsx.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { toButtonPrompt } from './scaffold-model.js';
import { BASE_SCAFFOLD } from './scaffold-data.js';

// The note wires the button by this id (std-23: surfaces pass buttonId + context only).
const RERANK_PROMPT_BUTTON_ID = 'reorder-boards-after-rerank';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;

const node = () => BASE_SCAFFOLD.promptButtons.find((b) => b.id === RERANK_PROMPT_BUTTON_ID);

describe('spec-592 — the re-rank follow-up Prompt Button (ac-25)', () => {
  it('is a prompt_button node in the Scaffold, offered on the re-rank note, with its label (ac-25)', () => {
    tagAc(AC(25));
    const b = node();
    expect(b, `the Scaffold must carry the '${RERANK_PROMPT_BUTTON_ID}' Prompt Button`).toBeTruthy();
    expect(b!.kind).toBe('prompt_button');
    expect(b!.surfaces).toEqual(['milestones-rerank']);
    expect(b!.label).toBe('Reorder the boards to match');
    expect(b!.rationale.length).toBeGreaterThan(0);
  });

  it('copies one line that needs no context from the note (spec-697)', () => {
    const line = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: RERANK_PROMPT_BUTTON_ID, context: {} });
    expect(line).toBe('Reorder the board to match the milestone order');
  });

  it('names no language, framework, path or tool, and no bare handle (std-22, ac-25)', () => {
    tagAc(AC(25));
    const { text, label } = node()!;
    for (const token of ['packages/', 'src/', '.ts', 'pnpm', 'npm ', 'React', 'TypeScript', 'git ', 'Claude Code', '({']) {
      expect(text, `the prompt must not name "${token}"`).not.toContain(token);
      expect(label, `the label must not name "${token}"`).not.toContain(token);
    }
    expect(text).not.toMatch(/\b(std|spec|dec|ac|doc|cl|t|ms)-\d+\b/i);
  });
});
