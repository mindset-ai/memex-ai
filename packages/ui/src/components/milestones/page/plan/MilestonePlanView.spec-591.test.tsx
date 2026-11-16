// spec-591 t-12 — Milestone acceptance on the Plan view gathers evidence from the start
// (Design & UX § Milestone acceptance: "Both also appear on the AC rows in Plan and In
// progress, so evidence can gather from the start").
//
//   ac-30  in Plan a writer gets Covered by · Edit (offering the milestone's Specs) and
//          + Add evidence on each AC row, and Remove on their own note, the signed-in
//          person read through useAuth.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { memberSpec, milestoneDetail } from '../../../../test/milestoneFixtures';

const AC30 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-30';

vi.mock('../../../../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => undefined }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada', name: 'Ada Quill' } }) }));

import { MilestonePlanView } from './MilestonePlanView';

const note = {
  id: 'note-1',
  body: 'Interview notes',
  authorUserId: 'u-ada',
  authorName: 'Ada Quill',
  createdAt: '2026-10-21T09:00:00.000Z',
  text: 'Added by Ada Quill, 21 Oct: Interview notes',
};

describe('spec-591 — Milestone acceptance in Plan', () => {
  it('offers Covered by (the milestone’s Specs), + Add evidence and Remove on your own note (ac-30)', async () => {
    tagAc(AC30);
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <MilestonePlanView
          milestone={milestoneDetail({
            specs: [memberSpec(11, 'draft'), memberSpec(12, 'specify')],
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
          canWrite
          onChanged={vi.fn()}
        />
      </MemoryRouter>,
    );
    const acs = screen.getByTestId('milestone-acs');
    expect(within(acs).getByRole('button', { name: '+ Add evidence: a note, links welcome (ac-1)' })).toBeInTheDocument();
    expect(within(acs).getByRole('button', { name: 'Remove your note on ac-1' })).toBeInTheDocument();
    // Not acceptable in Plan: the AC's menu holds Edit and Remove only (spec-608 t-1).
    await user.click(within(acs).getByRole('button', { name: 'Actions for ac-1' }));
    expect(within(acs).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Edit', 'Remove']);
    await user.keyboard('{Escape}');
    await user.click(within(acs).getByRole('button', { name: 'Covered by · Edit (ac-1)' }));
    const dialog = screen.getByTestId('milestone-ac-covers-dialog');
    expect(within(dialog).getAllByRole('checkbox').map((c) => c.closest('label')?.textContent)).toEqual([
      'spec-11 · Spec title 11',
      'spec-12 · Spec title 12',
    ]);
  });
});
