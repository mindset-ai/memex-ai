// spec-590 t-37 — the Manage-tags page knows which tags a milestone holds before anyone
// presses Delete (issue-6, ac-56).
//
// The bug: Delete on a milestone's tag opened the generic dialog ("Still in use on N
// Specs", an enabled "Delete from N Specs"); only the server's refusal (ac-30) stopped
// it, and the button stayed live so every press repeated the refused request. Now the
// catalogue carries each tag's `milestone` and the dialogs act on it:
//   - Delete of a bound tag: the binding message replaces the Spec-count line and the
//     confirm is disabled, and the dialog's description says why (screen readers). Switch
//     on, it names and links the milestone; switch off ({ bound: true }), it names
//     nothing (ac-38) and points org admins at Memex settings.
//   - Rename that would move a bound tag out of the milestone tag group: the same
//     treatment, with the way forward ("rename it within the group").
//   - A server refusal coded TAG_MILESTONE_BOUND keeps that tag's confirm disabled (a
//     binding made after the page loaded); any other failure stays retryable.
// RTL/jsdom; the api client, the live stream and the admin read are mocked.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { TAG_MILESTONE_BOUND_CODE } from '@memex/shared';
import { ManageTags } from './ManageTags';
import type { TagWithCount } from '../api/docs';
import { ApiError } from '../api/errors';
import { MilestonesSwitchProvider } from '../components/milestones/MilestonesSwitch';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const fetchWithCountsMock = vi.fn();
const renameMock = vi.fn();
const deleteMock = vi.fn();
const switchMock = vi.fn();
const { admin } = vi.hoisted(() => ({
  admin: { value: { isOrgAdmin: true, settingsHref: '/acme/team/settings' as string | null } },
}));

vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({
    isAuthenticated: true,
    membership: null,
    canWrite: true,
    isReadOnly: false,
    isVisitedReadOnly: false,
  }),
}));

vi.mock('../api/docs', async () => {
  const actual = await vi.importActual<typeof import('../api/docs')>('../api/docs');
  return {
    ...actual,
    fetchMemexTagsWithCounts: (...a: unknown[]) => fetchWithCountsMock(...a),
    createCatalogueTag: vi.fn(),
    renameCatalogueTag: (...a: unknown[]) => renameMock(...a),
    deleteCatalogueTag: (...a: unknown[]) => deleteMock(...a),
  };
});

vi.mock('../api/milestonesSwitch', () => ({
  fetchMilestonesSwitch: (...a: unknown[]) => switchMock(...a),
}));

vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));

vi.mock('../components/milestones/useMemexAdmin', () => ({ useMemexAdmin: () => admin.value }));

vi.mock('../components/PageHeader', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

function tag(overrides: Partial<TagWithCount> = {}): TagWithCount {
  return {
    id: `${overrides.scope ?? 'flat'}-${overrides.value ?? 'x'}`,
    memexId: 'm1',
    scope: null,
    value: 'x',
    createdAt: '2026-01-01T00:00:00Z',
    assignedCount: 0,
    milestone: null,
    ...overrides,
  };
}

const BOUND_ON = tag({
  scope: 'milestone',
  value: 'test 3',
  assignedCount: 2,
  milestone: { handle: 'ms-3', title: 'Launch day', archived: false },
});
const BOUND_ARCHIVED = tag({
  scope: 'milestone',
  value: 'old',
  assignedCount: 1,
  milestone: { handle: 'ms-1', title: 'Pilot', archived: true },
});
const BOUND_OFF = tag({ scope: 'milestone', value: 'test 4', assignedCount: 2, milestone: { bound: true } });
const LOOSE = tag({ scope: 'area', value: 'mcp', assignedCount: 2 });

const ON_DELETE = "milestone::test 3 belongs to milestone ms-3 (Launch day). A milestone's tag can't be deleted.";
const OFF_DELETE =
  "This tag belongs to a milestone, so it can't be deleted. Milestones can be re-enabled from Memex settings in order to break the link.";

const bindingRefusal = () =>
  new ApiError(400, 'The tag "area::mcp" cannot be deleted: milestone ms-9 is bound to it.', TAG_MILESTONE_BOUND_CODE);

function renderPage(opts: { provider?: boolean } = {}) {
  const page = opts.provider ? (
    <MilestonesSwitchProvider namespace="acme" memex="team">
      <ManageTags />
    </MilestonesSwitchProvider>
  ) : (
    <ManageTags />
  );
  return render(<MemoryRouter initialEntries={['/acme/team/specs/tags']}>{page}</MemoryRouter>);
}

async function openDelete(name: string) {
  const user = userEvent.setup();
  renderPage();
  await screen.findAllByTestId('tag-chip');
  await user.click(screen.getByRole('button', { name: `Delete ${name}` }));
  return { user, dialog: screen.getByTestId('tag-delete-dialog') };
}

async function openRename(name: string, opts: { provider?: boolean } = {}) {
  const user = userEvent.setup();
  renderPage(opts);
  await screen.findAllByTestId('tag-chip');
  await user.click(screen.getByRole('button', { name: `Rename ${name}` }));
  const dialog = screen.getByTestId('tag-rename-dialog');
  return { user, dialog, input: within(dialog).getByTestId('tag-dialog-input') };
}

beforeEach(() => {
  vi.clearAllMocks();
  admin.value = { isOrgAdmin: true, settingsHref: '/acme/team/settings' };
  fetchWithCountsMock.mockResolvedValue([BOUND_ON, BOUND_ARCHIVED, BOUND_OFF, LOOSE]);
  switchMock.mockResolvedValue({ memexId: 'm1', milestonesEnabled: true, milestoneTagGroup: 'milestone' });
});

describe('Delete of a milestone-bound tag (issue-6)', () => {
  it('does not offer an enabled Delete for a bound tag (the reported bug)', async () => {
    tagAc(AC(56));
    tagAc(AC(11));
    tagAc(AC(30));
    const { user, dialog } = await openDelete('milestone::test 3');
    const confirm = within(dialog).getByTestId('tag-dialog-confirm');
    expect(confirm).toBeDisabled();
    // A disabled confirm reads plain "Delete", never "Delete from N Specs".
    expect(confirm).toHaveTextContent(/^Delete$/);
    await user.click(confirm);
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('switch on: the binding message replaces the Spec-count line and links the milestone', async () => {
    tagAc(AC(56));
    tagAc(AC(30));
    const { dialog } = await openDelete('milestone::test 3');
    expect(within(dialog).queryByTestId('tag-delete-blast')).not.toBeInTheDocument();
    const notice = within(dialog).getByTestId('tag-milestone-binding');
    expect(notice).toHaveTextContent(ON_DELETE);
    expect(within(notice).getByRole('link', { name: /ms-3/ })).toHaveAttribute('href', '/acme/team/milestones/ms-3');
  });

  it('screen readers hear why Delete is disabled: the notice describes the dialog', async () => {
    tagAc(AC(56));
    await openDelete('milestone::test 3');
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(ON_DELETE);
  });

  it('switch on: an archived milestone is marked "(archived)"', async () => {
    tagAc(AC(56));
    tagAc(AC(30));
    const { dialog } = await openDelete('milestone::old');
    expect(within(dialog).getByTestId('tag-milestone-binding')).toHaveTextContent(
      "milestone::old belongs to milestone ms-1 (Pilot) (archived). A milestone's tag can't be deleted.",
    );
  });

  it('switch off: names no milestone (ac-38) and links Memex settings for an org admin', async () => {
    tagAc(AC(56));
    tagAc(AC(38));
    const { dialog } = await openDelete('milestone::test 4');
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeDisabled();
    expect(within(dialog).queryByTestId('tag-delete-blast')).not.toBeInTheDocument();
    const notice = within(dialog).getByTestId('tag-milestone-binding');
    expect(notice).toHaveTextContent(OFF_DELETE);
    expect(notice.textContent).not.toMatch(/ms-\d/);
    expect(within(notice).getByRole('link', { name: 'Memex settings' })).toHaveAttribute('href', '/acme/team/settings');
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(OFF_DELETE);
  });

  it('switch off, not an org admin: the same words, with no settings link', async () => {
    tagAc(AC(56));
    tagAc(AC(38));
    admin.value = { isOrgAdmin: false, settingsHref: '/acme/team/settings' };
    const { dialog } = await openDelete('milestone::test 4');
    const notice = within(dialog).getByTestId('tag-milestone-binding');
    expect(notice).toHaveTextContent(OFF_DELETE);
    expect(within(notice).queryByRole('link')).not.toBeInTheDocument();
  });

  it('an unbound tag keeps the Spec-count line and an enabled Delete', async () => {
    tagAc(AC(56));
    const { dialog } = await openDelete('area::mcp');
    expect(within(dialog).queryByTestId('tag-milestone-binding')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('tag-delete-blast')).toBeInTheDocument();
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeEnabled();
  });
});

describe('a binding refusal keeps that tag’s Delete disabled; other failures stay retryable', () => {
  it('TAG_MILESTONE_BOUND: disables the confirm, and again when the dialog is reopened', async () => {
    tagAc(AC(56));
    tagAc(AC(30));
    deleteMock.mockRejectedValue(bindingRefusal());
    const { user, dialog } = await openDelete('area::mcp');
    await user.click(within(dialog).getByTestId('tag-dialog-confirm'));
    await within(dialog).findByTestId('tag-dialog-block');
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeDisabled();
    await user.click(within(dialog).getByTestId('tag-dialog-confirm'));
    expect(deleteMock).toHaveBeenCalledTimes(1);

    await user.click(within(dialog).getByTestId('tag-dialog-cancel'));
    await waitFor(() => expect(screen.queryByTestId('tag-delete-dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Delete area::mcp' }));
    expect(within(screen.getByTestId('tag-delete-dialog')).getByTestId('tag-dialog-confirm')).toBeDisabled();
  });

  it.each([
    ['a 500', () => new ApiError(500, 'Internal server error')],
    ['a network error', () => new TypeError('Failed to fetch')],
    ['another 400', () => new ApiError(400, 'Something else went wrong')],
  ])('%s leaves Delete enabled so the person can retry', async (_label, failure) => {
    tagAc(AC(56));
    deleteMock.mockRejectedValueOnce(failure()).mockResolvedValueOnce({ removed: 1 });
    const { user, dialog } = await openDelete('area::mcp');
    await user.click(within(dialog).getByTestId('tag-dialog-confirm'));
    await within(dialog).findByTestId('tag-dialog-block');
    const confirm = within(dialog).getByTestId('tag-dialog-confirm');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(deleteMock).toHaveBeenCalledTimes(2);
  });

  it('once the binding is known, the server text (which names the handle) gives way to the notice', async () => {
    tagAc(AC(56));
    tagAc(AC(38));
    deleteMock.mockRejectedValue(bindingRefusal());
    const { user, dialog } = await openDelete('area::mcp');
    // The refetch after the refusal reports the binding, with the switch off.
    fetchWithCountsMock.mockResolvedValue([{ ...LOOSE, milestone: { bound: true } }]);
    await user.click(within(dialog).getByTestId('tag-dialog-confirm'));
    await within(dialog).findByTestId('tag-milestone-binding');
    expect(within(dialog).queryByTestId('tag-dialog-block')).not.toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/ms-\d/);
  });
});

describe('Rename of a milestone-bound tag out of the milestone tag group (ac-11)', () => {
  it('switch on: blocks the move with the way forward and a disabled confirm', async () => {
    tagAc(AC(56));
    tagAc(AC(11));
    tagAc(AC(30));
    const { user, dialog, input } = await openRename('milestone::test 3');
    await user.clear(input);
    await user.type(input, 'area::test 3');
    const notice = within(dialog).getByTestId('tag-milestone-binding');
    expect(notice).toHaveTextContent(
      'milestone::test 3 belongs to milestone ms-3 (Launch day), so it can\'t leave the milestone tag group. You can still rename it within "milestone".',
    );
    expect(notice).not.toHaveTextContent('Memex settings');
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeDisabled();
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(notice.textContent ?? '');

    // A complete flat name leaves the group too (once the person stops typing).
    await user.clear(input);
    await user.type(input, 'test 3');
    expect(await within(dialog).findByTestId('tag-milestone-binding')).toBeInTheDocument();
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeDisabled();
  });

  it('does not flash the refusal while a scoped name is typed from scratch', async () => {
    tagAc(AC(56));
    tagAc(AC(11));
    const { user, dialog, input } = await openRename('milestone::test 3');
    await user.clear(input);
    await user.type(input, 'milestone');
    // Mid-word: no `::` yet, and still typing — no alert, but no live confirm either.
    expect(within(dialog).queryByTestId('tag-milestone-binding')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeDisabled();
    await user.type(input, '::test three');
    await new Promise((r) => setTimeout(r, 600));
    expect(within(dialog).queryByTestId('tag-milestone-binding')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeEnabled();
  });

  it('allows a rename within the group, in any case', async () => {
    tagAc(AC(56));
    tagAc(AC(11));
    const { user, dialog, input } = await openRename('milestone::test 3');
    await user.clear(input);
    await user.type(input, 'Milestone::test three');
    expect(within(dialog).queryByTestId('tag-milestone-binding')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeEnabled();
  });

  it('switch off: blocks the move naming no milestone (ac-38), with the way forward', async () => {
    tagAc(AC(56));
    tagAc(AC(38));
    const { user, dialog, input } = await openRename('milestone::test 4');
    await user.clear(input);
    await user.type(input, 'area::test 4');
    const notice = within(dialog).getByTestId('tag-milestone-binding');
    expect(notice).toHaveTextContent(
      'This tag belongs to a milestone, so it can\'t leave its tag group. You can still rename it within "milestone".',
    );
    expect(notice.textContent).not.toMatch(/ms-\d/);
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeDisabled();
    expect(renameMock).not.toHaveBeenCalled();
  });

  it("reads the Memex's tag group from the Milestones switch when it has been read", async () => {
    tagAc(AC(56));
    tagAc(AC(11));
    // The group the server reports, not the tag's own scope, decides "within the group".
    switchMock.mockResolvedValue({ memexId: 'm1', milestonesEnabled: true, milestoneTagGroup: 'release' });
    const { user, dialog, input } = await openRename('milestone::test 3', { provider: true });
    await waitFor(() => expect(switchMock).toHaveBeenCalledWith('acme', 'team'));
    await user.clear(input);
    await user.type(input, 'release::test 3');
    expect(within(dialog).queryByTestId('tag-milestone-binding')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeEnabled();

    await user.clear(input);
    await user.type(input, 'milestone::test 3b');
    expect(within(dialog).getByTestId('tag-milestone-binding')).toHaveTextContent(
      'You can still rename it within "release".',
    );
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeDisabled();
  });
});
