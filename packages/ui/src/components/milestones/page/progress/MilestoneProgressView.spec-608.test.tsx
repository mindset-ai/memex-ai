// spec-608 t-6 — the In progress view opened from a later stage (dec-3).
//
//   ac-10  the stage bar opens In progress from Sign off and from Done without moving the
//          milestone: the real view, rendered for a milestone in those stages, offers no
//          Move to Sign off strip and reads no burn-up (both belong to a milestone that is
//          In progress). A writer still gets them when the milestone is In progress.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { memberSpec, milestoneDetail } from '../../../../test/milestoneFixtures';
import type { MilestoneStage } from '../../../../api/milestones';

const AC10 = 'mindset-prod/memex-building-itself/specs/spec-608/acs/ac-10';

vi.mock('../../../../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => undefined }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada', name: 'Ada Quill' } }) }));

const api = vi.hoisted(() => ({
  fetchMilestoneBurnup: vi.fn(),
  orderMilestoneSpecs: vi.fn(),
  changeMilestoneStage: vi.fn(),
}));
vi.mock('../../../../api/milestones', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../api/milestones')>()),
  ...api,
}));

import { MilestoneProgressView } from './MilestoneProgressView';

function renderAt(stage: MilestoneStage) {
  render(
    <MemoryRouter>
      <MilestoneProgressView
        milestone={milestoneDetail({
          stage,
          startedAt: '2026-10-10T09:00:00.000Z',
          specs: [memberSpec(11, 'build'), memberSpec(12, 'verify')],
        })}
        canWrite
        onChanged={vi.fn()}
        hold={() => () => undefined}
      />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.fetchMilestoneBurnup.mockReturnValue(new Promise(() => undefined));
});

describe('spec-608 — In progress, opened from a later stage (ac-10)', () => {
  it.each(['sign_off', 'done'] as const)(
    'at %s, a writer gets no Move to Sign off and no burn-up, and nothing is read or moved',
    (stage) => {
      tagAc(AC10);
      renderAt(stage);
      expect(screen.getByTestId('milestone-progress-view')).toBeInTheDocument();
      expect(screen.queryByTestId('milestone-advance-strip')).toBeNull();
      expect(screen.queryByTestId('milestone-move-to-sign-off')).toBeNull();
      expect(screen.queryByTestId('milestone-burnup')).toBeNull();
      expect(screen.queryByTestId('milestone-burnup-loading')).toBeNull();
      expect(api.fetchMilestoneBurnup).not.toHaveBeenCalled();
      expect(api.changeMilestoneStage).not.toHaveBeenCalled();
    },
  );

  it('In progress itself still offers Move to Sign off and the burn-up', () => {
    tagAc(AC10);
    renderAt('in_progress');
    expect(screen.getByTestId('milestone-move-to-sign-off')).toBeInTheDocument();
    expect(screen.getByTestId('milestone-burnup-loading')).toBeInTheDocument();
    expect(api.fetchMilestoneBurnup).toHaveBeenCalledWith('ms-4');
  });
});
