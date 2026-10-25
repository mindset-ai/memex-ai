// spec-592 t-9 — a pause entry on the history ledger reads as one line (ac-26 page half):
// "Paused by <name>: <reason> · with …" already names who and why, so the entry does not
// repeat them under it ("by …", "Reason: …"); the date stays in its column.

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneHistoryEvent } from '../../../../../api/milestones';
import { ScopeChangeEntry } from './ScopeChangeEntry';

const AC_26 = 'mindset-prod/memex-building-itself/specs/spec-592/acs/ac-26';

// Made-up people (std-31).
const event = (overrides: Partial<MilestoneHistoryEvent> = {}): MilestoneHistoryEvent => ({
  id: 'e-pause',
  kind: 'paused',
  milestoneHandle: 'ms-7',
  specId: null,
  specHandle: null,
  fromValue: null,
  toValue: { specs: ['spec-433', 'spec-434'] },
  reason: 'Waiting on the design review',
  actorUserId: 'u-1',
  actorName: 'Mira Holt',
  channel: 'mcp',
  createdAt: '2026-10-14T09:30:00.000Z',
  reasonAddedByName: null,
  reasonAddedAt: null,
  reasonAddedChannel: null,
  pending: false,
  specLinkable: false,
  ...overrides,
});

function renderEntry(e: MilestoneHistoryEvent) {
  render(
    <ul>
      <ScopeChangeEntry event={e} canWrite onAddReason={vi.fn()} />
    </ul>,
  );
  return screen.getByTestId('milestone-scope-change');
}

describe('spec-592 t-9: pause entries on the history ledger (ac-26)', () => {
  it('shows the pause as one line, with its date, and no repeated who or reason', () => {
    tagAc(AC_26);
    const entry = renderEntry(event());
    expect(screen.getByTestId('milestone-scope-change-what')).toHaveTextContent(
      'Paused by Mira Holt: Waiting on the design review · with spec-433, spec-434',
    );
    expect(screen.getByTestId('milestone-scope-change-date').querySelector('time')).toHaveAttribute(
      'datetime',
      '2026-10-14T09:30:00.000Z',
    );
    expect(screen.queryByTestId('milestone-scope-change-reason')).toBeNull();
    expect(entry).not.toHaveTextContent('by Mira Holtby');
    expect(entry.textContent?.match(/Mira Holt/g)).toHaveLength(1);
    expect(entry.textContent?.match(/Waiting on the design review/g)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Add reason/ })).toBeNull();
  });

  it('an unpause reads the same way', () => {
    tagAc(AC_26);
    renderEntry(event({ kind: 'unpaused', toValue: { specs: [] }, actorName: 'Rowan Pike', reason: 'Review done' }));
    expect(screen.getByTestId('milestone-scope-change-what')).toHaveTextContent('Unpaused by Rowan Pike: Review done');
    expect(screen.queryByTestId('milestone-scope-change-reason')).toBeNull();
  });

  it('other entries keep their by and Reason lines', () => {
    tagAc(AC_26);
    renderEntry(event({ kind: 'spec_joined', specHandle: 'spec-9', toValue: null, reason: 'Needed for launch' }));
    expect(screen.getByTestId('milestone-scope-change-reason')).toHaveTextContent('Reason: Needed for launch');
    expect(screen.getByText('by Mira Holt')).toBeInTheDocument();
  });
});
