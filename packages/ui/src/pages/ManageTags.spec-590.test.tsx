// spec-590 t-37 — the Manage-tags page knows which tags a milestone holds before anyone
// presses Delete (issue-6, ac-56).
//
// The bug: Delete on a milestone's tag opened the generic dialog ("Still in use on N
// Specs", an enabled "Delete from N Specs"); only the server's refusal (ac-30) stopped
// it, and the button stayed live so every press repeated the refused request. Now the
// catalogue carries each tag's `milestone` and the dialogs act on it:
//   - Delete of a bound tag: the binding message replaces the Spec-count line and the
//     confirm is disabled. Switch on, it names and links the milestone; switch off
//     ({ bound: true }), it names nothing (ac-38) and points org admins at Memex settings.
//   - Rename that would move a bound tag out of the milestone tag group: same treatment.
//   - Any server refusal of a delete keeps that tag's confirm disabled (a binding made
//     after the page loaded).
// RTL/jsdom; the api client, the live stream and the admin read are mocked.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { ManageTags } from './ManageTags';
import type { TagWithCount } from '../api/docs';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const fetchWithCountsMock = vi.fn();
const renameMock = vi.fn();
const deleteMock = vi.fn();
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
const BOUND_OFF = tag({ scope: 'milestone', value: 'test 4', assignedCount: 2, milestone: { bound: true } });
const LOOSE = tag({ scope: 'area', value: 'mcp', assignedCount: 2 });

const ON_DELETE = "milestone::test 3 belongs to milestone ms-3 (Launch day). A milestone's tag can't be deleted.";
const OFF_DELETE =
  "This tag belongs to a milestone, so it can't be deleted. Milestones can be re-enabled from Memex settings in order to break the link.";

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/acme/team/specs/tags']}>
      <ManageTags />
    </MemoryRouter>,
  );
}

async function openDelete(name: string) {
  const user = userEvent.setup();
  renderPage();
  await screen.findAllByTestId('tag-chip');
  await user.click(screen.getByRole('button', { name: `Delete ${name}` }));
  return { user, dialog: screen.getByTestId('tag-delete-dialog') };
}

async function openRename(name: string) {
  const user = userEvent.setup();
  renderPage();
  await screen.findAllByTestId('tag-chip');
  await user.click(screen.getByRole('button', { name: `Rename ${name}` }));
  return { user, dialog: screen.getByTestId('tag-rename-dialog') };
}

beforeEach(() => {
  vi.clearAllMocks();
  admin.value = { isOrgAdmin: true, settingsHref: '/acme/team/settings' };
  fetchWithCountsMock.mockResolvedValue([BOUND_ON, BOUND_OFF, LOOSE]);
});

describe('Delete of a milestone-bound tag (issue-6)', () => {
  it('does not offer an enabled Delete for a bound tag (the reported bug)', async () => {
    tagAc(AC(56));
    tagAc(AC(11));
    tagAc(AC(30));
    const { user, dialog } = await openDelete('milestone::test 3');
    const confirm = within(dialog).getByTestId('tag-dialog-confirm');
    expect(confirm).toBeDisabled();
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

describe('a server refusal keeps that tag’s Delete disabled (bound after the page loaded)', () => {
  it('disables the confirm after the refusal, and again when the dialog is reopened', async () => {
    tagAc(AC(56));
    tagAc(AC(30));
    deleteMock.mockRejectedValue(new Error('The tag "area::mcp" cannot be deleted: milestone ms-9 is bound to it.'));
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
});

describe('Rename of a milestone-bound tag out of the milestone tag group (ac-11)', () => {
  it('switch on: blocks the move with the binding message and a disabled confirm', async () => {
    tagAc(AC(56));
    tagAc(AC(11));
    tagAc(AC(30));
    const { user, dialog } = await openRename('milestone::test 3');
    const input = within(dialog).getByTestId('tag-dialog-input');
    await user.clear(input);
    await user.type(input, 'area::test 3');
    const notice = within(dialog).getByTestId('tag-milestone-binding');
    expect(notice).toHaveTextContent('milestone::test 3 belongs to milestone ms-3 (Launch day).');
    expect(notice).toHaveTextContent("A milestone's tag can't be renamed out of the milestone tag group");
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeDisabled();

    // A flat name leaves the group too.
    await user.clear(input);
    await user.type(input, 'test 3');
    expect(within(dialog).getByTestId('tag-milestone-binding')).toBeInTheDocument();
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeDisabled();
  });

  it('allows a rename within the group, in any case', async () => {
    tagAc(AC(56));
    tagAc(AC(11));
    const { user, dialog } = await openRename('milestone::test 3');
    const input = within(dialog).getByTestId('tag-dialog-input');
    await user.clear(input);
    await user.type(input, 'Milestone::test three');
    expect(within(dialog).queryByTestId('tag-milestone-binding')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeEnabled();
  });

  it('switch off: blocks the move naming no milestone (ac-38)', async () => {
    tagAc(AC(56));
    tagAc(AC(38));
    const { user, dialog } = await openRename('milestone::test 4');
    const input = within(dialog).getByTestId('tag-dialog-input');
    await user.clear(input);
    await user.type(input, 'area::test 4');
    const notice = within(dialog).getByTestId('tag-milestone-binding');
    expect(notice).toHaveTextContent("This tag belongs to a milestone, so it can't be renamed out of its tag group.");
    expect(notice.textContent).not.toMatch(/ms-\d/);
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeDisabled();
    expect(renameMock).not.toHaveBeenCalled();
  });
});
