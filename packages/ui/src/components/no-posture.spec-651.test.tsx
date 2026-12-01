// spec-651 ac-8: the web UI has no posture code outside the Spec page. Each phase
// offers ONE handoff prompt (no per-posture "Review prompt"), the doc-members role
// client is gone, and PostureDropdown / useDocRole / useSwitchPosture are deleted
// (ms-9's integration removed the inert shims once spec-645's Spec page stopped
// importing them). The Mindset Spec agent's missing `reviewer` value is
// pinned in ChatPanel.spec-585.test.tsx.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { PhaseHandoffLines } from './PhaseHandoffLines';
import * as docsApi from '../api/docs';
import type { SpecStatus } from '../api/types';

const AC8 = 'mindset-prod/memex-building-itself/specs/spec-651/acs/ac-8';

const context = {
  namespace: 'ns',
  memex: 'mx',
  handle: 'spec-1',
  title: 'A Spec',
  url: 'http://localhost/ns/mx/specs/spec-1',
};

function renderLines(phase: SpecStatus, canEdit: boolean) {
  return render(
    <MemoryRouter>
      <PhaseHandoffLines phase={phase} canEdit={canEdit} context={context} orgBlocks={[]} />
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('spec-651 ac-8: one prompt per phase, no posture code', () => {
  it.each([
    ['specify', 'Copy the Specify prompt'],
    ['build', 'Copy the Build prompt'],
    ['verify', 'Copy the Verify prompt'],
  ] as const)('%s shows exactly one handoff line and no Review prompt', (phase, linkText) => {
    tagAc(AC8);
    renderLines(phase, true);
    expect(screen.getAllByTestId('phase-handoff-line')).toHaveLength(1);
    expect(screen.getByText(linkText)).toBeInTheDocument();
    expect(screen.queryByTestId('review-handoff-line')).not.toBeInTheDocument();
    expect(screen.queryByText(/Review prompt/)).not.toBeInTheDocument();
  });

  it('a viewer without write access gets no prompt at all — no reviewer fallback', () => {
    tagAc(AC8);
    renderLines('specify', false);
    expect(screen.queryByTestId('phase-handoff-line')).not.toBeInTheDocument();
    expect(screen.queryByTestId('review-handoff-line')).not.toBeInTheDocument();
  });

  it('the doc-members role client is gone from the docs API', () => {
    tagAc(AC8);
    const api = docsApi as Record<string, unknown>;
    for (const removed of ['fetchDocRole', 'promoteToEditor', 'demoteToReviewer']) {
      expect(api[removed], removed).toBeUndefined();
    }
  });

  it('the posture modules are deleted, not left as shims', () => {
    tagAc(AC8);
    const left = {
      ...import.meta.glob('./PostureDropdown.tsx'),
      ...import.meta.glob('../hooks/useDocRole.ts'),
      ...import.meta.glob('../hooks/useSwitchPosture.ts'),
    };
    expect(Object.keys(left)).toEqual([]);
  });
});
