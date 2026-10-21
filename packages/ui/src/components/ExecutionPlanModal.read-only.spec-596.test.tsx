// spec-596 t-5 (ac-6) — a read-only viewer reads an execution plan and gets
// Close only: no Approve, no Request Changes. A writer still gets both (control).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import { ExecutionPlanModal } from './ExecutionPlanModal';

const AC_RO = 'mindset-prod/memex-building-itself/specs/spec-596/acs/ac-6';

const mockFetchDoc = vi.fn();
const mockFetchTaskComments = vi.fn();

vi.mock('../api/client', () => ({
  fetchDoc: (...a: unknown[]) => mockFetchDoc(...a),
  fetchTaskComments: (...a: unknown[]) => mockFetchTaskComments(...a),
  updateDocStatus: vi.fn(),
  createComment: vi.fn(),
}));

vi.mock('./AuthContext', () => ({
  useAuth: () => ({ user: { name: 'Reviewer', email: 'r@memex.ai' } }),
}));

const READINESS = 'READY — the plan is complete:\n\n- **all** sections filled\n- `pnpm test` green';

function makePlanDoc() {
  return {
    id: 'plan-1',
    status: 'draft',
    sections: [
      { id: 'sec-1', sectionType: 'approach', title: 'Approach', content: 'Do the thing.' },
    ],
  };
}

const task = { id: 't-1', seq: 3, title: 'Wire it up' } as never;

beforeEach(() => {
  vi.clearAllMocks();
  mockFetchDoc.mockResolvedValue(makePlanDoc());
  mockFetchTaskComments.mockResolvedValue([
    { id: 'c-1', content: READINESS, type: 'readiness_check', createdAt: '2026-06-01T00:00:00Z' },
  ]);
});

describe('spec-596: ExecutionPlanModal for a read-only viewer', () => {
  it('a reader sees the plan and Close, but no Approve or Request Changes (ac-6)', async () => {
    tagAc(AC_RO);
    render(<ExecutionPlanModal canWrite={false} task={task} planDocId="plan-1" onClose={() => {}} />);
    await screen.findByTestId('plan-readiness');
    expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('plan-approve')).toBeNull();
    expect(screen.queryByTestId('plan-request-changes')).toBeNull();
  });

  it('a writer still gets Approve and Request Changes (control)', async () => {
    tagAc(AC_RO);
    render(<ExecutionPlanModal canWrite task={task} planDocId="plan-1" onClose={() => {}} />);
    await screen.findByTestId('plan-readiness');
    expect(screen.getByTestId('plan-approve')).toBeInTheDocument();
    expect(screen.getByTestId('plan-request-changes')).toBeInTheDocument();
  });
});
