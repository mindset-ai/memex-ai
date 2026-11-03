// spec-591 t-10 — In progress: the way into Sign off (Design & UX § In progress). An
// advance strip above the fact tiles says when to move on and that sign-off is the
// owner's check, with Move to Sign off: a forward move, so no reason is asked.
//
//   ac-13  a visitor with write access gets the button and a read-only visitor does not
//          (dec-5: write access, nothing else).
// Untagged: pressing it moves the milestone to Sign off through the client, with no
// reason, once however often it is clicked, then reloads the page; a refusal is shown as
// the server said it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { memberSpec, milestoneDetail } from '../../../../test/milestoneFixtures';

const AC13 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-13';

vi.mock('../../../../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => undefined }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
// spec-591 t-12: the view's Milestone acceptance reads the signed-in person.
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada', name: 'Ada Quill' } }) }));

const api = vi.hoisted(() => ({ changeMilestoneStage: vi.fn(), orderMilestoneSpecs: vi.fn() }));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ApiError } from '../../../../api/errors';
import { MilestoneProgressView } from './MilestoneProgressView';

const STRIP_TEXT = 'In progress. When the work is nearly finished, move the milestone to Sign off to check it is really done.';

function renderView(canWrite: boolean) {
  const onChanged = vi.fn();
  const milestone = milestoneDetail({
    stage: 'in_progress',
    startedAt: '2026-10-10T09:00:00.000Z',
    specs: [memberSpec(11, 'build')],
  });
  render(
    <MemoryRouter>
      <MilestoneProgressView milestone={milestone} canWrite={canWrite} onChanged={onChanged} hold={() => () => undefined} />
    </MemoryRouter>,
  );
  return { onChanged };
}

const strip = () => screen.getByTestId('milestone-advance-strip');

beforeEach(() => {
  api.changeMilestoneStage.mockReset();
});

describe('spec-591 — Move to Sign off', () => {
  it("shows the strip above the facts, saying sign-off is the owner's check, with the button for a writer (ac-13)", () => {
    tagAc(AC13);
    renderView(true);
    expect(within(strip()).getByRole('button', { name: 'Move to Sign off' })).toBeInTheDocument();
    expect(within(strip()).getByText(STRIP_TEXT)).toBeInTheDocument();
    expect(within(strip()).getByText("Sign-off is the owner's check that the milestone is really finished.")).toBeInTheDocument();
    const firstFact = screen.getAllByTestId('milestone-fact-value')[0];
    expect(strip().compareDocumentPosition(firstFact) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('moves the milestone to Sign off with no reason, through the client, then reloads', async () => {
    const user = userEvent.setup();
    api.changeMilestoneStage.mockResolvedValue({
      id: 'id-4',
      handle: 'ms-4',
      from: 'in_progress',
      to: 'sign_off',
      reason: null,
      doneAt: null,
      doneRecord: null,
    });
    const { onChanged } = renderView(true);
    const button = within(strip()).getByRole('button', { name: 'Move to Sign off' });
    expect(button.className).toContain('bg-btn-primary');
    await user.click(button);
    expect(api.changeMilestoneStage).toHaveBeenCalledTimes(1);
    expect(api.changeMilestoneStage).toHaveBeenCalledWith('ms-4', 'sign_off');
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sends one move however often it is clicked: the button stays disabled until the page reloads', async () => {
    const user = userEvent.setup();
    api.changeMilestoneStage.mockResolvedValue({
      id: 'id-4',
      handle: 'ms-4',
      from: 'in_progress',
      to: 'sign_off',
      reason: null,
      doneAt: null,
      doneRecord: null,
    });
    renderView(true);
    const button = within(strip()).getByRole('button', { name: 'Move to Sign off' });
    await user.click(button);
    await user.click(button);
    await user.click(button);
    expect(api.changeMilestoneStage).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
  });

  it("shows a refusal as the server said it, and doesn't reload", async () => {
    const user = userEvent.setup();
    api.changeMilestoneStage.mockRejectedValue(new ApiError(409, 'ms-4 is not in progress.'));
    const { onChanged } = renderView(true);
    await user.click(within(strip()).getByRole('button', { name: 'Move to Sign off' }));
    expect(await within(strip()).findByRole('alert')).toHaveTextContent('ms-4 is not in progress.');
    expect(onChanged).not.toHaveBeenCalled();
    expect(within(strip()).getByRole('button', { name: 'Move to Sign off' })).toBeEnabled();
  });

  it('offers a read-only visitor the words but no button (ac-13)', () => {
    tagAc(AC13);
    renderView(false);
    expect(within(strip()).getByText(STRIP_TEXT)).toBeInTheDocument();
    expect(within(strip()).queryByRole('button')).toBeNull();
  });
});

// spec-591 t-12 — Milestone acceptance in In progress: the AC rows show here too, so
// covering Specs and evidence keep gathering while the work is built (s-2).
//   ac-30  a writer gets Covered by · Edit and + Add evidence, and Remove on their own
//          note (the signed-in person comes from useAuth); a read-only visitor gets the
//          rows with no actions.
describe('spec-591 — Milestone acceptance in In progress', () => {
  const AC30 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-30';
  const note = {
    id: 'note-1',
    body: 'Seen on staging',
    authorUserId: 'u-ada',
    authorName: 'Ada Quill',
    createdAt: '2026-10-21T09:00:00.000Z',
    text: 'Added by Ada Quill, 21 Oct: Seen on staging',
  };
  const withAc = (canWrite: boolean) =>
    render(
      <MemoryRouter>
        <MilestoneProgressView
          milestone={milestoneDetail({
            stage: 'in_progress',
            startedAt: '2026-10-10T09:00:00.000Z',
            specs: [memberSpec(11, 'build')],
            acs: [
              {
                id: 'mac-1',
                seq: 1,
                handle: 'ac-1',
                statement: 'Depot leads see every lantern in one place.',
                status: 'active',
                acceptedBy: null,
                acceptedAt: null,
                note: null,
                exception: null,
                acceptance: 'open',
                acceptanceLabel: 'Open',
                coveringSpecs: [],
                evidence: [note],
                evidenceHidden: 0,
                evidenceLines: [note.text],
                exceptionText: null,
              },
            ],
          })}
          canWrite={canWrite}
          onChanged={vi.fn()}
          hold={() => () => undefined}
        />
      </MemoryRouter>,
    );

  it('shows the AC rows with covering Specs, evidence and Remove on your own note (ac-30)', async () => {
    tagAc(AC30);
    const user = userEvent.setup();
    withAc(true);
    const acs = screen.getByTestId('milestone-acs');
    expect(within(acs).getByTestId('milestone-ac')).toHaveTextContent('Depot leads see every lantern in one place.');
    expect(within(acs).getByRole('button', { name: 'Covered by · Edit (ac-1)' })).toBeInTheDocument();
    expect(within(acs).getByRole('button', { name: '+ Add evidence: a note, links welcome (ac-1)' })).toBeInTheDocument();
    expect(within(acs).getByRole('button', { name: 'Remove your note on ac-1' })).toBeInTheDocument();
    // Accepting each AC is on its row's ⋯ menu (spec-608 t-1); the bulk review is Sign off's.
    expect(within(acs).queryByRole('button', { name: /Review and accept/ })).toBeNull();
    await user.click(within(acs).getByRole('button', { name: 'Actions for ac-1' }));
    expect(within(acs).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Edit', 'Accept', 'Remove']);
  });

  it('shows a read-only visitor the rows and no actions (ac-30)', () => {
    tagAc(AC30);
    withAc(false);
    expect(within(screen.getByTestId('milestone-acs')).queryByRole('button')).toBeNull();
    expect(screen.getByTestId('milestone-ac-evidence-line')).toHaveTextContent('Added by Ada Quill, 21 Oct: Seen on staging');
  });
});

// spec-591 t-24 (issue-6) — where Milestone acceptance sits in In progress. It is the left
// column's second section, directly under Order of work; Scope changes stays alone in the
// right column. On narrow screens, where the grid is one column, DOM order is the reading
// order: Order of work, then Milestone acceptance, then Scope changes.
//   ac-44  the bug from issue-6 (acceptance full width below both columns) no longer
//          reproduces.
describe('spec-591 — Milestone acceptance sits in the left column (issue-6)', () => {
  const AC44 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-44';
  const sections = () => {
    renderView(true);
    return {
      order: screen.getByRole('region', { name: 'Order of work' }),
      acs: screen.getByTestId('milestone-acs'),
      scope: screen.getByRole('region', { name: 'Scope changes' }),
    };
  };

  it('puts Milestone acceptance in the same column container as Order of work, inside the grid (ac-44)', () => {
    tagAc(AC44);
    const { order, acs, scope } = sections();
    const left = order.parentElement;
    expect(left).not.toBeNull();
    expect(acs.parentElement).toBe(left);
    // The left column is a cell of the two-column grid, beside the right column.
    const grid = left?.parentElement;
    expect(grid?.className).toContain('lg:grid-cols-2');
    expect(scope.parentElement?.parentElement).toBe(grid);
    expect(Array.from(grid?.children ?? [])).toEqual([left, scope.parentElement]);
  });

  it('leaves Scope changes alone in the right column (ac-44)', () => {
    tagAc(AC44);
    const { order, scope } = sections();
    const right = scope.parentElement;
    expect(right).not.toBe(order.parentElement);
    expect(Array.from(right?.children ?? [])).toEqual([scope]);
  });

  it('reads Order of work, then Milestone acceptance, then Scope changes in one column (ac-44)', () => {
    tagAc(AC44);
    const { order, acs, scope } = sections();
    expect(order.compareDocumentPosition(acs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(acs.compareDocumentPosition(scope) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
