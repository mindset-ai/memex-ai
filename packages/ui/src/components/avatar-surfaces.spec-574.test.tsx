// spec-574 — other people see a person's chosen avatar on the Spec board card (its owner,
// since spec-647), the Spec byline's assignee chips and the assign picker. Each surface is mounted and driven the
// way a viewer meets it [per std-45].
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-574';
const AC_OTHERS_SEE = `${SPEC}/acs/ac-4`;
const AC_NOTHING_CHOSEN = `${SPEC}/acs/ac-6`;

const fetchDocAssignees = vi.fn();
const listTeamMembersApi = vi.fn();
vi.mock('../api/client', () => ({
  fetchDocAssignees: (...a: unknown[]) => fetchDocAssignees(...a),
  assignUser: vi.fn(),
  unassignUser: vi.fn(),
  listTeamMembersApi: (...a: unknown[]) => listTeamMembersApi(...a),
}));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => ({ canWrite: true }) }));
vi.mock('./AuthContext', () => ({
  useAuth: () => ({ token: 'test-token', user: { id: 'u-me', email: 'me@x.com' } }),
}));
vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));

import { MemoryRouter } from 'react-router-dom';
import type { DocSummary } from '../api/types';
import { BylineAssignees } from './BylineAssignees';
import { KanbanColumn } from './spec-board/KanbanColumn';

const CHOSEN = { userId: 'u1', name: 'Wren Marsh', email: 'wren@x.com', avatarLabel: 'WV', avatarColor: 'teal' };
const PLAIN = { userId: 'u2', name: 'Wynn Ives', email: 'wynn@x.com', avatarLabel: null, avatarColor: null };

beforeEach(() => {
  vi.clearAllMocks();
  fetchDocAssignees.mockResolvedValue([]);
  listTeamMembersApi.mockResolvedValue([]);
});

function avatarsIn(el: HTMLElement) {
  return within(el).getAllByTestId('avatar');
}

// spec-647: a board card shows ONE avatar — the owner, its first assignee.
function renderCard(assignees: DocSummary['assignees']) {
  const doc = {
    id: 'd1',
    handle: 'spec-1',
    title: 'A spec',
    docType: 'spec',
    status: 'build',
    parentDocId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    statusChangedAt: '2026-01-01T00:00:00.000Z',
    sectionCount: 0,
    archivedAt: null,
    assignees,
  } as DocSummary;
  render(
    <MemoryRouter>
      <KanbanColumn
        id="build"
        label="Build"
        docs={[doc]}
        isOver={false}
        draggingId={null}
        buildMenuItems={() => []}
        canWrite={false}
        onDragStart={() => {}}
        onDragEnd={() => {}}
        onDragOver={() => {}}
        onDragLeave={() => {}}
        onDrop={() => {}}
      />
    </MemoryRouter>,
  );
  return screen.getByTestId('spec-card-owner');
}

describe('spec-574: the board card', () => {
  it("shows the owner's chosen letters and colour", () => {
    tagAc(AC_OTHERS_SEE);
    const [chosen] = avatarsIn(renderCard([CHOSEN, PLAIN]));
    expect(chosen!.textContent).toBe('WV');
    expect(chosen!.getAttribute('data-avatar-color')).toBe('teal');
  });

  it('shows the automatic look when the owner chose nothing', () => {
    tagAc(AC_NOTHING_CHOSEN);
    const [plain] = avatarsIn(renderCard([PLAIN]));
    expect(plain!.textContent).toBe('WI');
    expect(plain!.getAttribute('data-avatar-color')).toBe('default');
  });

  it('renders an assignee payload from an older server (no avatar fields) as before', () => {
    tagAc(AC_NOTHING_CHOSEN);
    const [only] = avatarsIn(renderCard([{ userId: 'u3', name: 'Sam', email: null }]));
    expect(only!.textContent).toBe('SA');
  });
});

describe('spec-574: the Spec byline and assign picker', () => {
  it("shows an assignee chip with that person's chosen avatar", async () => {
    tagAc(AC_OTHERS_SEE);
    fetchDocAssignees.mockResolvedValue([{ ...CHOSEN, assignedAt: '2026-01-01T00:00:00Z' }]);
    render(<BylineAssignees docId="d1" />);
    await screen.findByText('Wren Marsh');
    const [chip] = avatarsIn(screen.getByTestId('byline-assignees'));
    expect(chip!.textContent).toBe('WV');
    expect(chip!.getAttribute('data-avatar-color')).toBe('teal');
  });

  it("shows each roster member's chosen avatar in the assign picker", async () => {
    tagAc(AC_OTHERS_SEE);
    listTeamMembersApi.mockResolvedValue([
      { ...CHOSEN, role: 'member', joinedAt: '2026-01-01T00:00:00Z' },
      { ...PLAIN, role: 'member', joinedAt: '2026-01-01T00:00:00Z' },
    ]);
    render(<BylineAssignees docId="d1" />);
    await userEvent.click(await screen.findByRole('button', { name: /\+ assign/i }));
    // spec-590 t-28: roster rows show the person's name (the email only where none exists).
    const chosenRow = await screen.findByRole('option', { name: /Wren Marsh/ });
    const [chosenAvatar] = within(chosenRow).getAllByTestId('avatar');
    expect(chosenAvatar!.textContent).toBe('WV');
    expect(chosenAvatar!.getAttribute('data-avatar-color')).toBe('teal');
    const plainRow = screen.getByRole('option', { name: /Wynn Ives/ });
    expect(within(plainRow).getByTestId('avatar').textContent).toBe('WI');
  });
});
