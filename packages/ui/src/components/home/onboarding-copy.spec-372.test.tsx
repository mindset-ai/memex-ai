// spec-372 — the v3 copy + interaction changes on the onboarding step components.
//   ac-18 — the explore line (spec-697: the Scaffold's `explore-memex`) copies the
//           doc-grounded prompt; docs link.
//   ac-19 — step-1 reframe copy + no trailing periods on step headers.
// spec-697 deleted the parked Home Canvas steps (role triangle, specs-match-reality),
// so their cases (ac-2, ac-4, ac-6, ac-7, ac-15, ac-29, ac-43, ac-46) went with them.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';

const fetchJourneyStateApi = vi.hoisted(() => vi.fn());
vi.mock('../../api/journey', async () => {
  const real = await vi.importActual<typeof import('../../api/journey')>('../../api/journey');
  return { ...real, fetchJourneyStateApi };
});

import { CreateSpecStep } from './CreateSpecStep';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-372/acs/ac-${n}`;

beforeEach(() => {
  fetchJourneyStateApi.mockReset();
  fetchJourneyStateApi.mockResolvedValue({
    journeyMilestones: {},
    currentStepId: 'create-spec',
    steps: [],
    preview: false,
    canPreview: false,
  });
});

describe('spec-372 — step-1 reframe + prompts (ac-18, ac-19)', () => {
  it('ac-19: step-1 presents the renamed "Connect to the Memex MCP" copy with no trailing period', () => {
    // spec-421 t-2: step 2 renamed from "Build exactly what you decided" →
    // "Connect to the Memex MCP". Stage-2 prose removed from this step.
    tagAc(AC(19));
    const { container } = render(<CreateSpecStep preview />);
    const h2 = container.querySelector('h2');
    expect(h2).not.toBeNull();
    expect(h2!.textContent?.trim()).toBe('Connect to the Memex MCP');
    expect(h2!.textContent?.trim().endsWith('.')).toBe(false);
    // Subtitle still references the MCP magic.
    expect(container.textContent).toContain('Get the full magic of Memex by connecting to the MCP');
    // Stage-2 prose no longer in CreateSpecStep.
    expect(screen.queryByText(/Draft your first spec/)).toBeNull();
  });

  it('ac-18: the "Ask your agent about Memex" line copies the doc-grounded prompt; docs link points at the docs', async () => {
    tagAc(AC(18));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<CreateSpecStep preview />);

    // spec-697: the prompt is the Scaffold's `explore-memex` line, one line naming the docs.
    fireEvent.click(within(screen.getByTestId('copy-explore-prompt')).getByRole('button'));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toBe('Read https://www.memex.ai/docs and tell me what Memex is and how to connect it here');

    const docsLink = screen.getByTestId('mcp-docs-link') as HTMLAnchorElement;
    expect(docsLink.getAttribute('href')).toBe('https://www.memex.ai/docs#mcp-tools-reference');
  });
});
