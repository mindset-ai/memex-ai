// spec-591 t-22 (issue-4) — a paused member Spec carries spec-589's Paused pill on every
// milestone Spec row, in every stage: Plan (the milestone's Specs), In progress (Order of
// work) and Sign off (Specs left). One pill, the board's: the same "Paused" label and the
// same who/when/why tooltip (utils/pause-summary), from the shared PausedPill.
//
//   ac-42  issue-4 no longer reproduces: a paused member shows the pill in each stage and
//          an unpaused one does not.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { memberSpec, milestoneDetail, milestoneSignOff } from '../../../test/milestoneFixtures';
import { leftover, PAUSE } from '../../../test/signOffFixtures';
import { pauseSummary } from '../../../utils/pause-summary';

const AC42 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-42';

vi.mock('../../../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => undefined }));
vi.mock('../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada', name: 'Ada Quill' } }) }));

const api = vi.hoisted(() => ({
  changeMilestoneStage: vi.fn(),
  orderMilestoneSpecs: vi.fn(),
  searchSpecsForMilestone: vi.fn(),
  fetchMilestoneList: vi.fn(),
  fetchMilestoneHistory: vi.fn(),
  fetchMarkDoneCheck: vi.fn(),
}));
vi.mock('../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/milestones')>();
  return { ...actual, ...api };
});

import { MilestonePlanView } from './plan/MilestonePlanView';
import { MilestoneProgressView } from './progress/MilestoneProgressView';
import { MilestoneSignOffView } from './signoff/MilestoneSignOffView';

/** The board card's tooltip for this pause: the same line, cut at the board's 100 characters. */
const BOARD_TOOLTIP = pauseSummary(
  { pausedByName: PAUSE.byName, pausedLatestAt: PAUSE.at, pausedAt: PAUSE.at, pauseReason: PAUSE.reason },
  { maxReasonChars: 100 },
);

const PAUSED = { byName: PAUSE.byName, at: PAUSE.at, reason: PAUSE.reason };

/** A paused member (spec-13) and an unpaused one (spec-12), both in Build. */
const members = () => [
  memberSpec(12, 'build'),
  memberSpec(13, 'build', { pausedAt: PAUSE.at, pause: PAUSED }),
];

function rowOf(handle: string, testId: string): HTMLElement {
  const row = screen.getAllByTestId(testId).find((r) => r.getAttribute('data-handle') === handle);
  if (!row) throw new Error(`no ${testId} row for ${handle}`);
  return row;
}

function expectPausedPill(row: HTMLElement) {
  const pill = within(row).getByTestId('spec-row-paused');
  expect(pill).toHaveTextContent(/^Paused$/);
  expect(pill).toHaveAttribute('title', BOARD_TOOLTIP);
  expect(BOARD_TOOLTIP).toMatch(/^Paused by Bo Tamsin on .+: Waiting on the partner sandbox$/);
}

describe('spec-591 t-22 — the Paused pill on every milestone Spec row', () => {
  it("Plan: the milestone's Specs show the pill on a paused member only (ac-42)", () => {
    tagAc(AC42);
    render(
      <MemoryRouter>
        <MilestonePlanView milestone={milestoneDetail({ stage: 'plan', specs: members() })} canWrite onChanged={vi.fn()} />
      </MemoryRouter>,
    );
    expectPausedPill(rowOf('spec-13', 'milestone-spec'));
    expect(within(rowOf('spec-12', 'milestone-spec')).queryByTestId('spec-row-paused')).toBeNull();
  });

  it('In progress: Order of work shows the pill on a paused member only (ac-42)', () => {
    tagAc(AC42);
    const milestone = milestoneDetail({ stage: 'in_progress', startedAt: '2026-10-10T09:00:00.000Z', specs: members() });
    render(
      <MemoryRouter>
        <MilestoneProgressView milestone={milestone} canWrite onChanged={vi.fn()} hold={() => () => undefined} />
      </MemoryRouter>,
    );
    expectPausedPill(rowOf('spec-13', 'milestone-order-row'));
    expect(within(rowOf('spec-12', 'milestone-order-row')).queryByTestId('spec-row-paused')).toBeNull();
  });

  it('Sign off: Specs left shows the same pill, with its pause line, on a paused leftover only (ac-42)', () => {
    tagAc(AC42);
    const signOff = milestoneSignOff({
      leftovers: [leftover(12, 'build'), leftover(13, 'build', { paused: PAUSE })],
      nothingLeftText: null,
    });
    render(
      <MemoryRouter>
        <MilestoneSignOffView
          milestone={milestoneDetail({ stage: 'sign_off', startedAt: '2026-10-10T09:00:00.000Z', specs: members(), signOff })}
          signOff={signOff}
          canWrite
          onChanged={vi.fn()}
          hold={vi.fn(() => vi.fn())}
        />
      </MemoryRouter>,
    );
    const paused = screen.getByTestId('signoff-leftover-spec-13');
    expectPausedPill(paused);
    expect(paused).toHaveTextContent(PAUSE.text);
    expect(within(screen.getByTestId('signoff-leftover-spec-12')).queryByTestId('spec-row-paused')).toBeNull();
  });
});
