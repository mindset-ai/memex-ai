// spec-608 t-9 — plain copy on the Plan view (the owner's approved copy, 2026-11-02).
//
//   ac-7  The milestone page's helper text, agent hand-off box and stage bar are written in
//         plain words for someone who has never seen a Spec. Each helper describes only its
//         own section.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD } from '@memex/shared';
import { milestoneDetail } from '../../../../test/milestoneFixtures';

vi.mock('../../../../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => undefined }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada', name: 'Ada Quill' } }) }));
vi.mock('../../../ChatContext', () => ({ useChat: () => ({ addContextChip: () => {} }) }));

import { MilestonePlanView } from './MilestonePlanView';
import { MILESTONE_PROMPT_BUTTON_ID } from './handoff/AgentHandoffBox';

const AC7 = 'mindset-prod/memex-building-itself/specs/spec-608/acs/ac-7';

const NEED_HELPER = 'What this milestone is for: the problem, who it helps, and what is out of scope.';
const REFERENCES_HELPER = 'Links to the research and documents behind the need.';
const BOX_TITLE = "Find and draft this milestone's Specs with a coding agent";
// spec-697: the button copies one line at once, so the text says so.
const BOX_TEXT =
  'The button copies one line for a coding agent connected to Memex. The agent reads the need and the code, finds the Specs that already exist, and drafts the ones still missing for you to review.';
const BUTTON = 'Find and draft the Specs';

function renderPlan() {
  render(
    <MemoryRouter>
      <MilestonePlanView milestone={milestoneDetail()} canWrite onChanged={vi.fn()} />
    </MemoryRouter>,
  );
}

describe('spec-608 — plain copy on the Plan view (ac-7)', () => {
  it('the Need helper says what the milestone is for, and only that', () => {
    tagAc(AC7);
    renderPlan();
    const need = screen.getByTestId('milestone-need');
    const heading = within(need).getByRole('heading', { name: 'Need' });
    expect(heading.parentElement).toHaveTextContent(NEED_HELPER);
    // The old helper leaned on Spec vocabulary and described the references too.
    expect(need).not.toHaveTextContent("like a Spec's narrative");
    expect(need).not.toHaveTextContent('Link the research behind it');
  });

  it('the References helper describes the references', () => {
    tagAc(AC7);
    renderPlan();
    const refs = screen.getByTestId('milestone-references');
    expect(within(refs).getByRole('heading', { name: 'References' }).parentElement).toHaveTextContent(REFERENCES_HELPER);
  });

  it('the agent box has the approved title, text and button', async () => {
    tagAc(AC7);
    const user = userEvent.setup();
    renderPlan();
    const box = screen.getByTestId('milestone-agent-handoff');
    expect(box.querySelector('strong')).toHaveTextContent(BOX_TITLE);
    expect(box).toHaveAccessibleName(BOX_TITLE);
    expect(box).toHaveTextContent(BOX_TEXT);
    expect(box).not.toHaveTextContent("Specs that don't exist yet are written by the people who build them");
    // The label and the button's name are the Scaffold node's own (std-23), never page
    // props, and name the action (spec-697: no "Copy prompt", no dialog before the copy).
    const node = BASE_SCAFFOLD.promptButtons.find((b) => b.id === MILESTONE_PROMPT_BUTTON_ID)!;
    expect(node.label).toBe(BUTTON);
    const button = within(box).getByRole('button', { name: BUTTON });
    expect(button).toHaveTextContent(BUTTON);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
    await user.click(button);
    expect(await screen.findByTestId('copy-prompt-card')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
