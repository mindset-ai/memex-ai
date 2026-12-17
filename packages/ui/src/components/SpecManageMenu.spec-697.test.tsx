// spec-697 dec-2 — the Spec page's ⋯ menu has no "Spec Coding Agent" item, and the
// long prompts it and the other inline helpers carried are gone from the client.
//
//   ac-5 / ac-7  the Spec Coding Agent menu item, InitPromptDialog, specInitPrompt.ts (deleted),
//                taskInitPrompt.ts (deleted) and the dead createSpecPrompts prompts are gone; no
//                copy-prompt prose lives outside the Scaffold, and every copy-prompt
//                surface takes its line from it.

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DocWithGraph } from '../api/types';
import { SpecManageMenu } from './SpecManageMenu';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-697/acs/ac-${n}`;

const DOC = { id: 'doc-1', handle: 'spec-12', title: 'Saved filters', docType: 'spec', status: 'specify', decisions: [], tasks: [] } as unknown as DocWithGraph;

function renderMenu(canWrite: boolean) {
  render(
    <MemoryRouter>
      <SpecManageMenu doc={DOC} canWrite={canWrite} comments={{ sections: {}, decisions: {} } as never} openCommentCount={0} onChanged={vi.fn()} />
    </MemoryRouter>,
  );
}

describe('spec-697: the Spec Coding Agent menu item is gone (ac-5, ac-7)', () => {
  it('a writer opening the ⋯ menu finds the Spec actions but no Spec Coding Agent', async () => {
    tagAc(AC(5));
    tagAc(AC(7));
    const user = userEvent.setup();
    renderMenu(true);
    await user.click(screen.getByRole('button', { name: 'Actions for Saved filters' }));
    const items = screen.getAllByRole('menuitem').map((i) => i.textContent?.trim());
    expect(items).toContain('Rename');
    expect(items).toContain('Download MD');
    expect(items.some((t) => /coding agent/i.test(t ?? ''))).toBe(false);
    expect(screen.queryByText('Spec Coding Agent')).toBeNull();
  });

  it('the six-mode dialog and the inline prompt modules are deleted, not left unused', () => {
    tagAc(AC(5));
    tagAc(AC(7));
    const left = {
      ...import.meta.glob('./InitPromptDialog.tsx'),
      ...import.meta.glob('./PromptButton.tsx'),
      ...import.meta.glob('./PromptModal.tsx'),
      ...import.meta.glob('./PhaseHandoffLines.tsx'),
      ...import.meta.glob('../utils/specInitPrompt.ts'),
      ...import.meta.glob('../utils/taskInitPrompt.ts'),
      // The onboarding wizard's explore prompt moved into the Scaffold (`explore-memex`);
      // the other create-spec prompts were dead or parked.
      ...import.meta.glob('../utils/createSpecPrompts.ts'),
    };
    expect(Object.keys(left)).toEqual([]);
  });

  it('no client source writes a copy prompt to the clipboard itself: copy prompts go through CopyPromptButton', () => {
    tagAc(AC(7));
    const sources = import.meta.glob(['../**/*.tsx', '!../**/*.test.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(Object.keys(sources).some((p) => p.endsWith('/CopyPromptButton.tsx'))).toBe(true);
    const offenders = Object.entries(sources)
      .filter(([path, src]) => !path.endsWith('/CopyPromptButton.tsx') && /toButtonPrompt\(/.test(src))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});
