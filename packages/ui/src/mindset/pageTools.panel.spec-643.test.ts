// spec-643 (ac-10): the onboarding agent's render tools reach the page's action panel through
// the shared page-tool builder; they never reach the server's /execute.
import { describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { buildPageTools } from './pageTools';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-643/acs/ac-${n}`;

describe('panel page tools', () => {
  const deps = () => ({ execute: vi.fn(), confirm: vi.fn(), navigate: vi.fn(), handoff: vi.fn(), panel: vi.fn(() => 'shown') });
  const def = { name: 'render_spec_card', description: 'd', inputSchema: {}, panel: true };

  it('run in the page panel, never through /execute, with an activity label', async () => {
    tagAc(AC(10));
    const d = deps();
    const [tool] = buildPageTools([def], d);
    expect(tool!.runningDescription).toBe('Showing the spec');
    expect(await tool!.execute({ ref: 'a/b/specs/spec-1' })).toBe('shown');
    expect(d.panel).toHaveBeenCalledWith('render_spec_card', { ref: 'a/b/specs/spec-1' });
    expect(d.execute).not.toHaveBeenCalled();
  });

  it('answer with an error the agent can read on a page without a panel', async () => {
    tagAc(AC(10));
    const { panel: _omit, ...noPanel } = deps();
    const [tool] = buildPageTools([def], noPanel);
    expect(await tool!.execute({})).toMatch(/^Error: render_spec_card is not available/);
  });
});
