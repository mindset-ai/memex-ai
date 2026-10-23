// spec-591 t-10 — the "How milestones work" guide (Design & UX § Stages, everywhere; S19).
//
//   ac-11  it opens only when its "?" button is pressed: mounting it opens no dialog, and
//          opening, paging and closing it read and write no browser storage and send no
//          request (dec-3: no "seen" flag anywhere).
//   ac-7   it explains each stage and what each move does: four stage tabs, opening on the
//          milestone's current stage; each page has the stage name, its lead, "What
//          happens here" and "Moving on" ("Afterwards" on Done), all read from the
//          Scaffold (std-15); the footer has "n of 4", Back and "Next: <stage>" ("Got it"
//          on Done). Esc closes it and focus returns to the button.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_GUIDE_PROSE } from '@memex/shared/scaffold-data';
import { MILESTONE_STAGES, type MilestoneStage } from '../../../../api/milestones';
import { MilestoneGuideButton } from './MilestoneGuideButton';

// spec-591 t-15 (std-35): opening the guide is tracked as milestone.guide_opened {stage}.
// The telemetry hook is replaced here, so the ac-11 checks below keep asserting what the
// GUIDE itself reads and writes (no seen flag, no storage, no request); the advisory
// telemetry POST and its opt-out read are the shared hook's, tested in useTelemetry.test.ts.
const { trackSpy } = vi.hoisted(() => ({ trackSpy: vi.fn() }));
vi.mock('../../../../hooks/useTelemetry', () => ({
  useTelemetry: () => ({ track: trackSpy, optedOut: false, setOptOut: vi.fn() }),
}));

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

const STORAGE_METHODS = ['getItem', 'setItem', 'removeItem', 'clear', 'key'] as const;

let storageSpies: Array<ReturnType<typeof vi.spyOn>> = [];
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  trackSpy.mockClear();
  storageSpies =STORAGE_METHODS.map((m) => vi.spyOn(Storage.prototype, m));
  fetchSpy = vi.fn(() => Promise.reject(new Error('the guide must send no request')));
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  for (const spy of storageSpies) spy.mockRestore();
  vi.unstubAllGlobals();
});

function expectNoStateTouched() {
  for (const spy of storageSpies) expect(spy).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
}

const guideButton = () => screen.getByRole('button', { name: 'How milestones work' });
const dialog = () => screen.getByRole('dialog', { name: 'How milestones work' });

describe('spec-591 — the guide opens only from its button (ac-11)', () => {
  it('mounting it opens no dialog and touches no storage', () => {
    tagAc(AC(11));
    render(<MilestoneGuideButton stage="in_progress" />);
    expect(guideButton()).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expectNoStateTouched();
  });

  it('opens on a click, and opening, paging and closing it read and write no browser or server state', async () => {
    tagAc(AC(11));
    const user = userEvent.setup();
    render(<MilestoneGuideButton stage="plan" />);
    await user.click(guideButton());
    expect(dialog()).toBeInTheDocument();
    await user.click(within(dialog()).getByRole('button', { name: 'Next: In progress' }));
    await user.click(within(dialog()).getByRole('tab', { name: 'Done' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expectNoStateTouched();
  });

  it('opens again from the button after it was closed: nothing remembers it was seen', async () => {
    tagAc(AC(11));
    const user = userEvent.setup();
    const { unmount } = render(<MilestoneGuideButton stage="sign_off" />);
    await user.click(guideButton());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    unmount();
    render(<MilestoneGuideButton stage="sign_off" />);
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(guideButton());
    expect(dialog()).toBeInTheDocument();
    expectNoStateTouched();
  });
});

describe('spec-591 — opening the guide is tracked (std-35)', () => {
  it('tracks milestone.guide_opened with the stage on each open, never on mount', async () => {
    const user = userEvent.setup();
    render(<MilestoneGuideButton stage="sign_off" />);
    expect(trackSpy).not.toHaveBeenCalled();
    await user.click(guideButton());
    expect(trackSpy).toHaveBeenCalledTimes(1);
    expect(trackSpy).toHaveBeenCalledWith('milestone.guide_opened', { stage: 'sign_off' });
    // Paging and closing are not opens.
    await user.click(within(dialog()).getByRole('button', { name: 'Next: Done' }));
    await user.keyboard('{Escape}');
    expect(trackSpy).toHaveBeenCalledTimes(1);
    await user.click(guideButton());
    expect(trackSpy).toHaveBeenCalledTimes(2);
  });
});

const labelOf = (stage: MilestoneStage) => MILESTONE_STAGES.find((s) => s.key === stage)!.label;

describe('spec-591 — the guide explains each stage and each move (ac-7)', () => {
  it('has four stage tabs and opens on the current stage', async () => {
    tagAc(AC(7));
    const user = userEvent.setup();
    render(<MilestoneGuideButton stage="sign_off" />);
    await user.click(guideButton());
    const tabs = within(dialog()).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Plan', 'In progress', 'Sign off', 'Done']);
    expect(within(dialog()).getByRole('tab', { selected: true })).toHaveTextContent('Sign off');
    expect(within(dialog()).getByRole('tabpanel')).toHaveAccessibleName('Sign off');
    expect(within(dialog()).getByText('3 of 4')).toBeInTheDocument();
  });

  it.each(MILESTONE_STAGES.map((s) => s.key))("shows the %s page's content from the Scaffold", async (stage) => {
    tagAc(AC(7));
    const user = userEvent.setup();
    render(<MilestoneGuideButton stage={stage} />);
    await user.click(guideButton());
    const page = MILESTONE_GUIDE_PROSE.pages[stage];
    const panel = within(dialog()).getByRole('tabpanel');
    expect(within(panel).getByRole('heading', { name: labelOf(stage) })).toBeInTheDocument();
    expect(within(panel).getByText(page.lead)).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'What happens here' })).toBeInTheDocument();
    expect(within(panel).getAllByRole('listitem').map((li) => li.textContent)).toEqual([...page.whatHappens]);
    expect(within(panel).getByRole('heading', { name: page.movingOnHeading })).toBeInTheDocument();
    const callout = within(panel).getByTestId('milestone-guide-callout');
    for (const line of page.movingOn) expect(within(callout).getByText(line)).toBeInTheDocument();
  });

  it('pages with Back and Next, ends with Got it, and says n of 4', async () => {
    tagAc(AC(7));
    const user = userEvent.setup();
    render(<MilestoneGuideButton stage="plan" />);
    await user.click(guideButton());
    const d = dialog();
    expect(within(d).getByText('1 of 4')).toBeInTheDocument();
    expect(within(d).getByRole('button', { name: 'Back' })).toBeDisabled();
    await user.click(within(d).getByRole('button', { name: 'Next: In progress' }));
    expect(within(d).getByRole('tab', { selected: true })).toHaveTextContent('In progress');
    expect(within(d).getByText('2 of 4')).toBeInTheDocument();
    await user.click(within(d).getByRole('button', { name: 'Next: Sign off' }));
    await user.click(within(d).getByRole('button', { name: 'Next: Done' }));
    expect(within(d).getByText('4 of 4')).toBeInTheDocument();
    expect(within(d).queryByRole('button', { name: /^Next/ })).toBeNull();
    expect(within(d).getByRole('heading', { name: 'Afterwards' })).toBeInTheDocument();
    await user.click(within(d).getByRole('button', { name: 'Back' }));
    expect(within(d).getByRole('tab', { selected: true })).toHaveTextContent('Sign off');
    await user.click(within(d).getByRole('button', { name: 'Next: Done' }));
    await user.click(within(d).getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Back onto page 1 hands focus to the selected tab, so it never falls out of the dialog', async () => {
    tagAc(AC(7));
    const user = userEvent.setup();
    render(<MilestoneGuideButton stage="in_progress" />);
    await user.click(guideButton());
    const d = dialog();
    expect(within(d).getByText('2 of 4')).toBeInTheDocument();
    await user.click(within(d).getByRole('button', { name: 'Back' }));
    expect(within(d).getByText('1 of 4')).toBeInTheDocument();
    expect(within(d).getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(d.contains(document.activeElement)).toBe(true);
    expect(within(d).getByRole('tab', { selected: true })).toHaveTextContent('Plan');
    expect(within(d).getByRole('tab', { selected: true })).toHaveFocus();
  });

  it('switches page from a tab, and with the arrow keys along the tabs', async () => {
    tagAc(AC(7));
    const user = userEvent.setup();
    render(<MilestoneGuideButton stage="in_progress" />);
    await user.click(guideButton());
    const d = dialog();
    await user.click(within(d).getByRole('tab', { name: 'Plan' }));
    expect(within(d).getByRole('tabpanel')).toHaveAccessibleName('Plan');
    await user.keyboard('{ArrowRight}');
    expect(within(d).getByRole('tab', { selected: true })).toHaveTextContent('In progress');
    expect(within(d).getByRole('tab', { selected: true })).toHaveFocus();
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(within(d).getByRole('tab', { selected: true })).toHaveTextContent('Done');
  });

  it('closes on Esc and gives focus back to its button', async () => {
    tagAc(AC(7));
    const user = userEvent.setup();
    render(<MilestoneGuideButton stage="done" />);
    await user.click(guideButton());
    expect(dialog()).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(guideButton()).toHaveFocus();
  });
});
