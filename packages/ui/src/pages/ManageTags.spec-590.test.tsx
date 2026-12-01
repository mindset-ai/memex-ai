// spec-590 t-37 — the Manage-tags page knows which tags a milestone holds before anyone
// presses Delete (issue-6, ac-56).
//
// The bug: Delete on a milestone's tag opened the generic dialog ("Still in use on N
// Specs", an enabled "Delete from N Specs"); only the server's refusal (ac-30) stopped
// it, and the button stayed live so every press repeated the refused request. Now the
// catalogue carries each tag's `milestone` and the dialogs act on it:
//   - Delete of a bound tag: spec-599 dec-3 replaced the disabled confirm with a dialog
//     that offers no Delete at all: "[tag] is ms-N's tag", Cancel and Open ms-N, its text
//     the dialog's description (screen readers). Switch off ({ bound: true }), it names
//     no milestone (ac-38), has nothing to open, and keeps c-69's pointer to Memex
//     settings (a link for org admins only).
//   - Rename that would move a bound tag out of the milestone tag group: the binding
//     notice, with the way forward ("rename it within the group").
//   - A server refusal coded TAG_MILESTONE_BOUND (a binding made after the page loaded)
//     re-reads the catalogue and swaps in that dialog, so the refused request is never
//     repeated; any other failure stays retryable.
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
// A tag no Spec carries: the only one whose Delete reaches the confirm (spec-599 dec-3).
const SPARE = tag({ scope: 'area', value: 'spare', assignedCount: 0 });

const MILESTONE_TAG_TEXT =
  "A milestone's tag is archived with its milestone, and can't be archived or deleted on its own.";
// spec-590 c-69's owner-approved pointer, kept in the switched-off dialog (spec-599 review M2).
const OFF_POINTER = 'Milestones can be re-enabled from Memex settings in order to break the link.';

const bindingRefusal = () =>
  new ApiError(400, 'The tag "area::spare" cannot be deleted: milestone ms-9 is bound to it.', TAG_MILESTONE_BOUND_CODE);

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
  return { user, dialog: screen.getByRole('dialog') };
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
  fetchWithCountsMock.mockResolvedValue([BOUND_ON, BOUND_ARCHIVED, BOUND_OFF, LOOSE, SPARE]);
  switchMock.mockResolvedValue({ memexId: 'm1', milestonesEnabled: true, milestoneTagGroup: 'milestone' });
});

describe('Delete of a milestone-bound tag (issue-6)', () => {
  it('does not offer a Delete for a bound tag (the reported bug)', async () => {
    tagAc(AC(56));
    tagAc(AC(11));
    tagAc(AC(30));
    const { dialog } = await openDelete('milestone::test 3');
    expect(dialog).toHaveAttribute('data-testid', 'tag-milestone-dialog');
    expect(within(dialog).queryByRole('button', { name: /Delete/ })).not.toBeInTheDocument();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('switch on: the dialog names the milestone and opens it', async () => {
    tagAc(AC(56));
    tagAc(AC(30));
    const { dialog } = await openDelete('milestone::test 3');
    expect(dialog).toHaveAccessibleName("milestone::test 3 is ms-3's tag");
    expect(within(dialog).getByRole('button', { name: 'Open ms-3' })).toBeInTheDocument();
  });

  it('screen readers hear why: the text describes the dialog', async () => {
    tagAc(AC(56));
    await openDelete('milestone::test 3');
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(MILESTONE_TAG_TEXT);
  });

  it("switch on: an archived milestone's tag names its milestone too", async () => {
    tagAc(AC(56));
    tagAc(AC(30));
    const { dialog } = await openDelete('milestone::old');
    expect(dialog).toHaveAccessibleName("milestone::old is ms-1's tag");
  });

  it('switch off: names no milestone (ac-38) and links Memex settings for an org admin', async () => {
    tagAc(AC(56));
    tagAc(AC(38));
    const { dialog } = await openDelete('milestone::test 4');
    expect(dialog).toHaveAccessibleName("milestone::test 4 is a milestone's tag");
    expect(dialog.textContent).not.toMatch(/ms-\d/);
    expect(within(dialog).getAllByRole('button').map((b) => b.textContent)).toEqual(['×', 'Cancel']);
    const pointer = within(dialog).getByTestId('tag-milestone-settings');
    expect(pointer).toHaveTextContent(OFF_POINTER);
    expect(within(pointer).getByRole('link', { name: 'Memex settings' })).toHaveAttribute('href', '/acme/team/settings?tab=features');
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(`${MILESTONE_TAG_TEXT} ${OFF_POINTER}`);
  });

  it('switch off, not an org admin: the same words, with no settings link', async () => {
    tagAc(AC(56));
    tagAc(AC(38));
    admin.value = { isOrgAdmin: false, settingsHref: '/acme/team/settings' };
    const { dialog } = await openDelete('milestone::test 4');
    const pointer = within(dialog).getByTestId('tag-milestone-settings');
    expect(pointer).toHaveTextContent(OFF_POINTER);
    expect(within(pointer).queryByRole('link')).not.toBeInTheDocument();
  });

  it('an unbound tag no Spec carries gets an enabled Delete tag', async () => {
    tagAc(AC(56));
    const { dialog } = await openDelete('area::spare');
    expect(dialog).toHaveAttribute('data-testid', 'tag-delete-dialog');
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeEnabled();
  });
});

describe('a binding refusal is never repeated; other failures stay retryable', () => {
  it('TAG_MILESTONE_BOUND: the milestone dialog replaces the confirm, and again when Delete is pressed again', async () => {
    tagAc(AC(56));
    tagAc(AC(30));
    deleteMock.mockRejectedValue(bindingRefusal());
    const { user, dialog } = await openDelete('area::spare');
    // The re-read after the refusal reports the binding.
    fetchWithCountsMock.mockResolvedValue([
      BOUND_ON,
      { ...SPARE, milestone: { handle: 'ms-9', title: 'Late', archived: false } },
    ]);
    await user.click(within(dialog).getByTestId('tag-dialog-confirm'));
    const refusal = await screen.findByRole('dialog', { name: "area::spare is ms-9's tag" });
    await user.click(within(refusal).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Delete area::spare' }));
    expect(screen.getByRole('dialog', { name: "area::spare is ms-9's tag" })).toBeInTheDocument();
    expect(deleteMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a 500', () => new ApiError(500, 'Internal server error')],
    ['a network error', () => new TypeError('Failed to fetch')],
    ['another 400', () => new ApiError(400, 'Something else went wrong')],
  ])('%s leaves Delete enabled so the person can retry', async (_label, failure) => {
    tagAc(AC(56));
    deleteMock.mockRejectedValueOnce(failure()).mockResolvedValueOnce({ removed: 1 });
    const { user, dialog } = await openDelete('area::spare');
    await user.click(within(dialog).getByTestId('tag-dialog-confirm'));
    await within(dialog).findByTestId('tag-dialog-block');
    const confirm = within(dialog).getByTestId('tag-dialog-confirm');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(deleteMock).toHaveBeenCalledTimes(2);
  });

  it('switch off: the refusal after a stale page names no milestone', async () => {
    tagAc(AC(56));
    tagAc(AC(38));
    deleteMock.mockRejectedValue(bindingRefusal());
    const { user, dialog } = await openDelete('area::spare');
    fetchWithCountsMock.mockResolvedValue([{ ...SPARE, milestone: { bound: true } }]);
    await user.click(within(dialog).getByTestId('tag-dialog-confirm'));
    const refusal = await screen.findByRole('dialog', { name: "area::spare is a milestone's tag" });
    expect(refusal.textContent).not.toMatch(/ms-\d/);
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
