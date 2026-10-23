// spec-591 t-11 — the Sign off view (Design & UX § Sign off): the callout, Specs left, Out
// of scope, the open issues and Milestone acceptance. Every count and line is the server's
// (signOff.*.text / detail / stateText / callout / markDone.blockers), shown as sent.
//
//   ac-1   every Spec not Done is listed, in board order, with its phase; the open issues on
//          Specs in Build, Verify or Done are listed as the read sends them (the read leaves
//          out Draft and Specify), under their helper line; no issues, no section.
//   ac-2   each leftover offers Won't do and Move to milestone, each open issue Won't fix,
//          Convert to task and Convert to Spec; a settled one shows its outcome instead;
//          Out of scope rows (won't do, moved, removed, archived elsewhere) are struck
//          through, with the server's line.
//   ac-5   Mark milestone done is disabled, with one line per missing condition, until every
//          Spec is Done and every AC is accepted; open issues never disable it.
//   ac-26  a paused leftover shows the Paused pill and its "paused by …" line, keeps both
//          actions, and holds Mark done.
// Every action is a named button, and a read-only visitor gets none of them.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail, milestoneSignOff } from '../../../../test/milestoneFixtures';
import type { MilestoneSignOffView as SignOffData } from '../../../../api/milestones';
import { leftover, outOfScope, PAUSE, signOffIssue } from '../../../../test/signOffFixtures';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

const api = vi.hoisted(() => ({
  fetchMilestoneList: vi.fn(),
  fetchMilestoneHistory: vi.fn(),
  settleLeftoverSpec: vi.fn(),
  settleMilestoneIssue: vi.fn(),
  fetchMarkDoneCheck: vi.fn(),
  changeMilestoneStage: vi.fn(),
}));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

// t-15: the view reads the signed-in person (MilestoneAcs' evidence actions) and tracks
// settles; both hooks are replaced so the view renders outside the app's providers.
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-pat', name: 'Pat Example' } }) }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
import { MilestoneSignOffView } from './MilestoneSignOffView';

const HELD: SignOffData['markDone'] = {
  ready: false,
  specsNotDone: 2,
  acsNotAccepted: 1,
  openIssues: 1,
  blockers: ['2 Specs are not Done', '1 milestone AC is not accepted'],
};

const UNSETTLED = (): SignOffData =>
  milestoneSignOff({
    leftovers: [leftover(12, 'build'), leftover(11, 'verify')],
    outOfScope: [outOfScope(14, 'wont_do'), outOfScope(15, 'moved'), outOfScope(17, 'removed'), outOfScope(16, 'archived')],
    deliveredText: "Delivered 3 · 1 won't do · 1 moved · 1 removed · 1 archived elsewhere",
    issues: [
      signOffIssue(2, 'spec-11', 'verify'),
      signOffIssue(3, 'spec-11', 'verify', {
        state: 'wont_fix',
        reason: 'Cosmetic only',
        stateText: "Won't fix: Cosmetic only",
      }),
    ],
    nothingLeftText: null,
    markDone: HELD,
    callout: {
      title: "Sign-off is the owner's check that the milestone is really finished.",
      body: 'Before Mark done: 2 Specs not Done · 1 milestone AC to accept.',
      advisory: "Also open: 1 issue. These don't block; you'll be warned at Mark done.",
    },
  });

function renderView(signOff: SignOffData, canWrite = true) {
  const onChanged = vi.fn();
  const release = vi.fn();
  const hold = vi.fn(() => release);
  const milestone = milestoneDetail({ stage: 'sign_off', startedAt: '2026-10-10T09:00:00.000Z', signOff });
  render(
    <MemoryRouter>
      <MilestoneSignOffView
        milestone={milestone}
        signOff={signOff}
        canWrite={canWrite}
        onChanged={onChanged}
        hold={hold}
      />
    </MemoryRouter>,
  );
  return { onChanged, hold, release };
}

const callout = () => screen.getByTestId('signoff-callout');
const specsLeft = () => screen.getByRole('region', { name: 'Specs left' });

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
});

describe('spec-591 — the Sign off callout', () => {
  it("shows the server's blocking counts, and the advisory issue count quieter on a line of its own (ac-5)", () => {
    tagAc(AC(5));
    renderView(UNSETTLED());
    const main = within(callout()).getByTestId('signoff-callout-main');
    expect(main).toHaveTextContent(
      "Sign-off is the owner's check that the milestone is really finished. Before Mark done: 2 Specs not Done · 1 milestone AC to accept.",
    );
    const advisory = within(callout()).getByTestId('signoff-callout-advisory');
    expect(advisory).toHaveTextContent("Also open: 1 issue. These don't block; you'll be warned at Mark done.");
    expect(main).not.toContainElement(advisory);
  });

  it('keeps Mark milestone done disabled, with one line per missing condition, until both hold (ac-5)', () => {
    tagAc(AC(5));
    renderView(UNSETTLED());
    expect(within(callout()).getByRole('button', { name: 'Mark milestone done' })).toBeDisabled();
    const lines = within(within(callout()).getByTestId('signoff-mark-done-blockers')).getAllByRole('listitem');
    expect(lines.map((l) => l.textContent)).toEqual(['2 Specs are not Done', '1 milestone AC is not accepted']);
  });

  it('enables Mark milestone done once ready, even with open issues, and says Ready (ac-5)', () => {
    tagAc(AC(5));
    renderView(
      milestoneSignOff({
        issues: [signOffIssue(2, 'spec-11', 'done')],
        markDone: { ready: true, specsNotDone: 0, acsNotAccepted: 0, openIssues: 1, blockers: [] },
        callout: {
          title: 'Ready.',
          body: 'Every Spec is Done and every milestone AC is accepted.',
          advisory: "Also open: 1 issue. These don't block; you'll be warned at Mark done.",
        },
      }),
    );
    expect(within(callout()).getByTestId('signoff-callout-main')).toHaveTextContent(
      'Ready. Every Spec is Done and every milestone AC is accepted.',
    );
    expect(within(callout()).getByRole('button', { name: 'Mark milestone done' })).toBeEnabled();
    expect(within(callout()).queryByTestId('signoff-mark-done-blockers')).not.toBeInTheDocument();
  });

  it('offers Back to In progress, and Scope changes shows the summary since the original plan', async () => {
    const user = userEvent.setup();
    renderView(UNSETTLED());
    expect(within(callout()).getByRole('button', { name: 'Back to In progress' })).toBeInTheDocument();
    const toggle = within(callout()).getByRole('button', { name: 'Scope changes' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('signoff-scope-summary')).not.toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const summary = screen.getByTestId('signoff-scope-summary');
    expect(within(summary).getByRole('heading', { name: 'Scope changes since the original plan' })).toBeInTheDocument();
    // The server's line, as sent.
    expect(summary).toHaveTextContent("Delivered 3 · 1 won't do · 1 moved · 1 removed · 1 archived elsewhere");
  });
});

describe('spec-591 — Specs left and Out of scope', () => {
  it('lists every Spec not Done in the order sent, with its phase, and Waiting on verify (ac-1)', () => {
    tagAc(AC(1));
    renderView(UNSETTLED());
    const rows = within(specsLeft()).getAllByTestId(/^signoff-leftover-/);
    expect(rows.map((r) => r.getAttribute('data-handle'))).toEqual(['spec-12', 'spec-11']);
    expect(within(rows[0]).getByTestId('spec-row-phase')).toHaveTextContent('Build');
    expect(within(rows[1]).getByTestId('spec-row-phase')).toHaveTextContent('Verify');
    expect(rows[1]).toHaveTextContent('Waiting on verify');
  });

  it("offers Won't do and Move to milestone on every leftover, Verify included (ac-2)", () => {
    tagAc(AC(2));
    renderView(UNSETTLED());
    for (const handle of ['spec-12', 'spec-11']) {
      const row = screen.getByTestId(`signoff-leftover-${handle}`);
      expect(within(row).getByRole('button', { name: `Won't do: ${handle}` })).toBeInTheDocument();
      expect(within(row).getByRole('button', { name: `Move to milestone: ${handle}` })).toBeInTheDocument();
    }
  });

  it('lists won\'t do, moved, removed and archived-elsewhere Specs struck through under Out of scope (ac-2)', () => {
    tagAc(AC(2));
    renderView(UNSETTLED());
    const out = screen.getByRole('list', { name: 'Out of scope' });
    const rows = within(out).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-handle'))).toEqual(['spec-14', 'spec-15', 'spec-17', 'spec-16']);
    expect(rows[0]).toHaveTextContent("Won't do: Not needed for launch");
    expect(rows[1]).toHaveTextContent('Moved to ms-7: Follows launch');
    expect(rows[2]).toHaveTextContent('Removed: Not this release');
    expect(rows[3]).toHaveTextContent('Archived by Ada Quill: Folded into spec-3');
    for (const row of rows) {
      expect(within(row).getByTestId('signoff-out-title')).toHaveClass('line-through');
      expect(within(row).queryByRole('button')).not.toBeInTheDocument();
    }
  });

  it('says "All Specs are Done." when nothing is left (ac-1)', () => {
    tagAc(AC(1));
    renderView(milestoneSignOff());
    expect(within(specsLeft()).getByText('All Specs are Done.')).toBeInTheDocument();
    expect(within(specsLeft()).queryByTestId(/^signoff-leftover-/)).not.toBeInTheDocument();
  });

  it('shows a paused leftover with the Paused pill and its line, both actions, and Mark done held (ac-26)', () => {
    tagAc(AC(26));
    renderView(
      milestoneSignOff({
        leftovers: [leftover(13, 'build', { paused: PAUSE })],
        nothingLeftText: null,
        markDone: { ready: false, specsNotDone: 1, acsNotAccepted: 0, openIssues: 0, blockers: ['1 Spec is not Done'] },
        callout: {
          title: "Sign-off is the owner's check that the milestone is really finished.",
          body: 'Before Mark done: 1 Spec not Done.',
          advisory: null,
        },
      }),
    );
    const row = screen.getByTestId('signoff-leftover-spec-13');
    expect(within(row).getByTestId('signoff-paused-pill')).toHaveTextContent('Paused');
    expect(row).toHaveTextContent('paused by Bo Tamsin, 20 Oct: Waiting on the partner sandbox');
    expect(within(row).getByRole('button', { name: "Won't do: spec-13" })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Move to milestone: spec-13' })).toBeInTheDocument();
    expect(within(callout()).getByRole('button', { name: 'Mark milestone done' })).toBeDisabled();
  });
});

describe('spec-591 — Open issues on these Specs', () => {
  it('lists the issues the read sends, under the helper line, two lines each with their state (ac-1)', () => {
    tagAc(AC(1));
    renderView(UNSETTLED());
    const section = screen.getByRole('region', { name: 'Open issues on these Specs' });
    expect(section).toHaveTextContent(
      "Only for Specs that are built or being built. A Spec that hasn't started is moved or dropped above, and its issues go with it.",
    );
    const rows = within(section).getAllByTestId(/^signoff-issue-/);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('issue-2');
    expect(rows[0]).toHaveTextContent('Issue title 2');
    expect(rows[0]).toHaveTextContent('on spec-11 · bug');
    expect(rows[0]).toHaveTextContent('Open');
  });

  it("offers Won't fix, Convert to task and Convert to Spec on an open issue; a settled one shows its outcome (ac-2)", () => {
    tagAc(AC(2));
    renderView(UNSETTLED());
    const open = screen.getByTestId('signoff-issue-spec-11-issue-2');
    for (const name of ["Won't fix: issue-2", 'Convert to task: issue-2', 'Convert to Spec: issue-2']) {
      expect(within(open).getByRole('button', { name })).toBeInTheDocument();
    }
    const settled = screen.getByTestId('signoff-issue-spec-11-issue-3');
    expect(settled).toHaveTextContent("Won't fix: Cosmetic only");
    expect(within(settled).queryByRole('button')).not.toBeInTheDocument();
  });

  // The Draft / Specify exclusion itself is proved by the server read (reads-signoff.spec-591).
  it('has no issues section when the read lists none', () => {
    renderView(milestoneSignOff({ leftovers: [leftover(12, 'draft')], nothingLeftText: null }));
    expect(screen.queryByRole('region', { name: 'Open issues on these Specs' })).not.toBeInTheDocument();
  });
});

describe('spec-591 — live refetches while a dialog is open', () => {
  it('holds them while a dialog is open, and releases them when it closes', async () => {
    const user = userEvent.setup();
    const { hold, release } = renderView(UNSETTLED());
    expect(hold).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: "Won't do: spec-12" }));
    expect(hold).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe('spec-591 — Sign off for a read-only visitor', () => {
  it('shows the lists and Scope changes, but no write action at all', () => {
    renderView(UNSETTLED(), false);
    const view = screen.getByTestId('milestone-signoff-view');
    const names = within(view)
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(names).toEqual(['Scope changes']);
    expect(screen.getByTestId('signoff-leftover-spec-12')).toBeInTheDocument();
    expect(screen.getByTestId('milestone-acs')).toBeInTheDocument();
  });
});
