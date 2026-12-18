// spec-651 ac-8: the web UI has no posture code outside the Spec page. Each phase
// offers ONE handoff prompt (no per-posture "Review prompt"), the doc-members role
// client is gone, and PostureDropdown / useDocRole / useSwitchPosture are deleted
// (ms-9's integration removed the inert shims once spec-645's Spec page stopped
// importing them). The Mindset Spec agent's missing `reviewer` value is
// pinned in ChatPanel.spec-585.test.tsx.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD } from '@memex/shared';
import { phaseButtonId } from '../spec-page/prompts';
import * as docsApi from '../api/docs';

const AC8 = 'mindset-prod/memex-building-itself/specs/spec-651/acs/ac-8';

afterEach(() => {
  vi.restoreAllMocks();
});

// spec-697 deleted the never-mounted PhaseHandoffLines; the Spec page's control bar picks
// the phase's one prompt through phaseButtonId, so the rule is pinned there.
describe('spec-651 ac-8: one prompt per phase, no posture code', () => {
  it.each([
    ['specify', 'plan-handoff'],
    ['build', 'opening-build-handoff'],
    ['verify', 'verify-spec'],
  ] as const)('%s offers exactly one handoff prompt and no Review prompt', (phase, buttonId) => {
    tagAc(AC8);
    expect(phaseButtonId(phase)).toBe(buttonId);
    expect(BASE_SCAFFOLD.promptButtons.filter((b) => /review prompt/i.test(b.label))).toEqual([]);
  });

  it('draft and done offer no phase prompt, for anyone', () => {
    tagAc(AC8);
    expect(phaseButtonId('draft')).toBeNull();
    expect(phaseButtonId('done')).toBeNull();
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
