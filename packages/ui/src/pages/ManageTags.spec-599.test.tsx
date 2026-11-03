// spec-599 t-5 — Manage Tags archive: the Archived (n) accordion, the Archive, Delete and
// milestone-tag dialogs (dec-3, dec-4, exact copy), the reserved-name refusal on New tag
// (dec-2), and an archived milestone's tag with Milestones switched off (ac-22).
// RTL/jsdom; the api client, the live stream and the admin read are mocked. The catalogue
// read (`with-counts`) carries live and archived tags alike; the page splits them.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { TAG_CARRIED_BY_SPECS_CODE, TAG_MILESTONE_BOUND_CODE } from '@memex/shared';
import { ManageTags } from './ManageTags';
import type { TagWithCount } from '../api/docs';
import { ApiError } from '../api/errors';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

const fetchWithCountsMock = vi.fn();
const createMock = vi.fn();
const deleteMock = vi.fn();
const archiveMock = vi.fn();
const restoreMock = vi.fn();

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
    createCatalogueTag: (...a: unknown[]) => createMock(...a),
    renameCatalogueTag: vi.fn(),
    deleteCatalogueTag: (...a: unknown[]) => deleteMock(...a),
    archiveCatalogueTag: (...a: unknown[]) => archiveMock(...a),
    restoreCatalogueTag: (...a: unknown[]) => restoreMock(...a),
  };
});

vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
vi.mock('../components/milestones/useMemexAdmin', () => ({
  useMemexAdmin: () => ({ isOrgAdmin: false, settingsHref: null }),
}));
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
    archivedAt: null,
    archivedByName: null,
    assignedCount: 0,
    milestone: null,
    ...overrides,
  };
}

const ARCHIVED_AT = '2026-10-20T12:00:00Z';

const CARRIED = tag({ scope: 'area', value: 'mcp', assignedCount: 2 });
const LONE = tag({ value: 'refactr', assignedCount: 0 });
const ONE = tag({ value: 'solo', assignedCount: 1 });
const LIVE_MS = tag({
  scope: 'milestone',
  value: 'launch',
  assignedCount: 4,
  milestone: { handle: 'ms-3', title: 'Launch day', archived: false },
});
const ARCH_PLAIN = tag({
  scope: 'sprint',
  value: '42',
  assignedCount: 6,
  archivedAt: ARCHIVED_AT,
  archivedByName: 'Sam Sample',
});
const ARCH_MS = tag({
  scope: 'milestone',
  value: 'board-v2',
  assignedCount: 9,
  archivedAt: ARCHIVED_AT,
  archivedByName: 'Sam Sample',
  milestone: { handle: 'ms-1', title: 'Pilot', archived: true },
});

const CATALOGUE = [CARRIED, LONE, ONE, LIVE_MS, ARCH_PLAIN, ARCH_MS];

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/acme/team/specs/tags']}>
      <Routes>
        <Route path="/:ns/:mx/specs/tags" element={<ManageTags />} />
        <Route path="/:ns/:mx/milestones/:handle" element={<p>milestone page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

async function ready() {
  const user = userEvent.setup();
  renderPage();
  await screen.findAllByTestId('tag-row');
  return user;
}

const rowFor = (label: string) =>
  screen.getAllByTestId('tag-row').find((r) => within(r).queryByRole('button', { name: `Rename ${label}` }))!;

const archivedRows = () => screen.queryAllByTestId('archived-tag-row');
const archivedRowFor = (label: string) =>
  archivedRows().find((r) => within(r).getByTestId('tag-chip').getAttribute('title') === label)!;

async function openArchived(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /^Archived \(\d+\)$/ }));
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchWithCountsMock.mockResolvedValue(CATALOGUE);
});

// ── ac-9 + ac-4: the Archived (n) accordion ────────────────────────────────────
describe('the Archived (n) accordion (dec-4)', () => {
  it('is collapsed by default, with no explanation text, and archived tags sit only inside it', async () => {
    tagAc(AC(9));
    tagAc(AC(4));
    await ready();
    const toggle = screen.getByRole('button', { name: 'Archived (2)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(archivedRows()).toHaveLength(0);
    // The live list never shows an archived tag.
    const liveLabels = screen.getAllByTestId('tag-row').map((r) => within(r).getByTestId('tag-chip').getAttribute('title'));
    expect(liveLabels).not.toContain('sprint::42');
    expect(liveLabels).not.toContain('milestone::board-v2');
    // No explanation text beside the accordion.
    const section = screen.getByTestId('archived-tags');
    expect(section.querySelectorAll('p')).toHaveLength(0);
  });

  it('opens to rows reading "Archived [date] by [person]", with Filter the board and Restore', async () => {
    tagAc(AC(9));
    tagAc(AC(4));
    const user = await ready();
    await openArchived(user);
    expect(screen.getByRole('button', { name: 'Archived (2)' })).toHaveAttribute('aria-expanded', 'true');
    const row = archivedRowFor('sprint::42');
    expect(row).toHaveTextContent('Archived 20 Oct 2026 by Sam Sample');
    expect(row).toHaveTextContent('6 Specs');
    // The only place an archived tag is offered as a board filter (dec-1).
    expect(within(row).getByRole('link', { name: 'Filter the board' })).toHaveAttribute(
      'href',
      '/acme/team/specs?tags=sprint%3A%3A42',
    );
    expect(within(row).getByRole('button', { name: 'Restore sprint::42' })).toBeEnabled();
  });

  it("an archived milestone's tag shows Archived with ms-N and Open ms-N, and no Restore", async () => {
    tagAc(AC(9));
    tagAc(AC(3));
    const user = await ready();
    await openArchived(user);
    const row = archivedRowFor('milestone::board-v2');
    expect(row).toHaveTextContent('Archived with ms-1');
    expect(within(row).getByRole('link', { name: 'Open ms-1' })).toHaveAttribute('href', '/acme/team/milestones/ms-1');
    expect(within(row).queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument();
    expect(within(row).queryByRole('link', { name: 'Filter the board' })).not.toBeInTheDocument();
  });

  it('is not drawn when nothing is archived', async () => {
    tagAc(AC(9));
    fetchWithCountsMock.mockResolvedValue([CARRIED, LONE]);
    await ready();
    expect(screen.queryByTestId('archived-tags')).not.toBeInTheDocument();
  });
});

// ── ac-9: the live rows ────────────────────────────────────────────────────────
describe('live rows (dec-3)', () => {
  it('every row shows Rename, Archive and Delete, and Delete is never disabled', async () => {
    tagAc(AC(9));
    await ready();
    for (const label of ['area::mcp', 'refactr', 'solo', 'milestone::launch']) {
      const row = rowFor(label);
      expect(within(row).getByRole('button', { name: `Rename ${label}` })).toBeEnabled();
      expect(within(row).getByRole('button', { name: `Archive ${label}` })).toBeEnabled();
      expect(within(row).getByRole('button', { name: `Delete ${label}` })).toBeEnabled();
    }
  });

  it("a live milestone's tag row links its ms-N", async () => {
    tagAc(AC(9));
    await ready();
    expect(within(rowFor('milestone::launch')).getByRole('link', { name: 'ms-3' })).toHaveAttribute(
      'href',
      '/acme/team/milestones/ms-3',
    );
    expect(within(rowFor('area::mcp')).queryByRole('link')).not.toBeInTheDocument();
  });
});

// ── ac-9: the dialogs, exact copy ───────────────────────────────────────────────
describe('dialogs (dec-3, dec-4)', () => {
  it('Archive: "Archive [tag]", the Specs it stays on, Cancel and Archive tag, no reason', async () => {
    tagAc(AC(9));
    const user = await ready();
    await user.click(screen.getByRole('button', { name: 'Archive area::mcp' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive area::mcp' });
    expect(dialog).toHaveTextContent(
      'It stays on the 2 Specs that carry it, and is no longer offered in pickers and filters.',
    );
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument();
    const footer = screen.getByTestId('tag-archive-dialog-footer');
    expect(within(footer).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel', 'Archive tag']);
  });

  it('Archive of a tag one Spec carries says "1 Spec"', async () => {
    tagAc(AC(9));
    const user = await ready();
    await user.click(screen.getByRole('button', { name: 'Archive solo' }));
    expect(screen.getByRole('dialog', { name: 'Archive solo' })).toHaveTextContent(
      'It stays on the 1 Spec that carries it, and is no longer offered in pickers and filters.',
    );
  });

  it('Delete of a carried tag: "[tag] can\'t be deleted", Cancel and Archive instead', async () => {
    tagAc(AC(9));
    const user = await ready();
    await user.click(screen.getByRole('button', { name: 'Delete area::mcp' }));
    const dialog = screen.getByRole('dialog', { name: "area::mcp can't be deleted" });
    expect(dialog).toHaveTextContent('2 Specs carry it. Archive it instead: those Specs keep it.');
    const footer = screen.getByTestId('tag-carried-dialog-footer');
    expect(within(footer).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel', 'Archive instead']);
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("Delete and Archive of a milestone's tag: \"[tag] is ms-N's tag\", Cancel and Open ms-N", async () => {
    tagAc(AC(9));
    tagAc(AC(3));
    const user = await ready();
    for (const verb of ['Delete', 'Archive']) {
      await user.click(screen.getByRole('button', { name: `${verb} milestone::launch` }));
      const dialog = screen.getByRole('dialog', { name: "milestone::launch is ms-3's tag" });
      expect(dialog).toHaveTextContent(
        "A milestone's tag is archived with its milestone, and can't be archived or deleted on its own.",
      );
      const footer = screen.getByTestId('tag-milestone-dialog-footer');
      expect(within(footer).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel', 'Open ms-3']);
      await user.click(within(footer).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    }
    expect(deleteMock).not.toHaveBeenCalled();
    expect(archiveMock).not.toHaveBeenCalled();
  });

  it('Delete of a tag no Spec carries: "Delete [tag]", Cancel and a danger Delete tag', async () => {
    tagAc(AC(9));
    const user = await ready();
    await user.click(screen.getByRole('button', { name: 'Delete refactr' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete refactr' });
    expect(dialog).toHaveTextContent("No Spec carries it. This can't be undone.");
    const footer = screen.getByTestId('tag-delete-dialog-footer');
    expect(within(footer).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel', 'Delete tag']);
    expect(within(footer).getByRole('button', { name: 'Delete tag' }).className).toMatch(/status-danger/);
  });

  it('Escape closes a dialog and returns focus to the row button that opened it', async () => {
    tagAc(AC(9));
    const user = await ready();
    const trigger = screen.getByRole('button', { name: 'Archive area::mcp' });
    await user.click(trigger);
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });
});

// ── ac-3: archive, restore, delete, and the refusals ────────────────────────────
describe('archive and restore a tag no milestone holds (ac-3)', () => {
  it('Archive tag archives it: it leaves the live list for the Archived section, keeping its Specs', async () => {
    tagAc(AC(3));
    tagAc(AC(4));
    archiveMock.mockResolvedValue({
      tag: { ...CARRIED, archivedAt: '2026-11-02T12:00:00Z', archivedByName: 'Sam Sample' },
      changed: true,
    });
    const user = await ready();
    await user.click(screen.getByRole('button', { name: 'Archive area::mcp' }));
    await user.click(screen.getByRole('button', { name: 'Archive tag' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(archiveMock).toHaveBeenCalledWith(CARRIED.id);
    expect(screen.queryByRole('button', { name: 'Rename area::mcp' })).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'Archived (3)' });
    // Focus lands on the section the tag moved to, not on <body>.
    expect(toggle).toHaveFocus();
    await user.click(toggle);
    const row = archivedRowFor('area::mcp');
    expect(row).toHaveTextContent('2 Specs');
    expect(row).toHaveTextContent('Archived 2 Nov 2026 by Sam Sample');
  });

  it('Archive instead, from the refused Delete, archives the tag', async () => {
    tagAc(AC(3));
    archiveMock.mockResolvedValue({ tag: { ...CARRIED, archivedAt: ARCHIVED_AT, archivedByName: 'Sam Sample' }, changed: true });
    const user = await ready();
    await user.click(screen.getByRole('button', { name: 'Delete area::mcp' }));
    await user.click(screen.getByRole('button', { name: 'Archive instead' }));
    await waitFor(() => expect(archiveMock).toHaveBeenCalledWith(CARRIED.id));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Archived (3)' })).toBeInTheDocument();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('Restore brings an archived tag back to the live list', async () => {
    tagAc(AC(3));
    restoreMock.mockResolvedValue({ tag: { ...ARCH_PLAIN, archivedAt: null, archivedByName: null }, changed: true });
    const user = await ready();
    await openArchived(user);
    await user.click(screen.getByRole('button', { name: 'Restore sprint::42' }));
    await waitFor(() => expect(restoreMock).toHaveBeenCalledWith(ARCH_PLAIN.id));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename sprint::42' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Archived (1)' })).toBeInTheDocument();
  });

  it('a failed Restore says why, and the tag stays archived', async () => {
    tagAc(AC(3));
    restoreMock.mockRejectedValue(new ApiError(500, 'Something went wrong'));
    const user = await ready();
    await openArchived(user);
    await user.click(screen.getByRole('button', { name: 'Restore sprint::42' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(archivedRowFor('sprint::42')).toBeInTheDocument();
  });

  it('Open ms-N goes to the milestone', async () => {
    tagAc(AC(3));
    const user = await ready();
    await user.click(screen.getByRole('button', { name: 'Archive milestone::launch' }));
    await user.click(screen.getByRole('button', { name: 'Open ms-3' }));
    expect(await screen.findByText('milestone page')).toBeInTheDocument();
  });

  it('Delete tag deletes a tag no Spec carries, with a named confirmation and no Spec count', async () => {
    tagAc(AC(3));
    deleteMock.mockResolvedValue({ removed: 1, affectedDocIds: [] });
    const user = await ready();
    await user.click(screen.getByRole('button', { name: 'Delete refactr' }));
    await user.click(screen.getByRole('button', { name: 'Delete tag' }));
    await waitFor(() => expect(screen.getByTestId('manage-tags-toast')).toHaveTextContent("Deleted 'refactr'"));
    expect(screen.getByTestId('manage-tags-toast').textContent).not.toMatch(/Spec/);
    expect(screen.queryByRole('button', { name: 'Rename refactr' })).not.toBeInTheDocument();
  });

  it('a Delete the server refuses as carried (stale page) turns into the "can\'t be deleted" dialog', async () => {
    tagAc(AC(3));
    deleteMock.mockRejectedValue(
      new ApiError(400, 'The tag "refactr" can\'t be deleted: 3 Specs carry it.', TAG_CARRIED_BY_SPECS_CODE),
    );
    const user = await ready();
    fetchWithCountsMock.mockResolvedValue([CARRIED, { ...LONE, assignedCount: 3 }, ONE, LIVE_MS, ARCH_PLAIN, ARCH_MS]);
    await user.click(screen.getByRole('button', { name: 'Delete refactr' }));
    await user.click(screen.getByRole('button', { name: 'Delete tag' }));
    const dialog = await screen.findByRole('dialog', { name: "refactr can't be deleted" });
    expect(dialog).toHaveTextContent('3 Specs carry it. Archive it instead: those Specs keep it.');
    expect(screen.getByRole('button', { name: 'Rename refactr' })).toBeInTheDocument();
  });

  it("an Archive the server refuses as a milestone's (stale page) turns into the milestone dialog", async () => {
    tagAc(AC(3));
    archiveMock.mockRejectedValue(
      new ApiError(400, 'The tag "area::mcp" is ms-9\'s tag.', TAG_MILESTONE_BOUND_CODE),
    );
    const user = await ready();
    fetchWithCountsMock.mockResolvedValue([
      { ...CARRIED, milestone: { handle: 'ms-9', title: 'Late binding', archived: false } },
      LONE,
    ]);
    await user.click(screen.getByRole('button', { name: 'Archive area::mcp' }));
    await user.click(screen.getByRole('button', { name: 'Archive tag' }));
    expect(await screen.findByRole('dialog', { name: "area::mcp is ms-9's tag" })).toBeInTheDocument();
  });

  it('any other Archive failure stays in the dialog to retry', async () => {
    tagAc(AC(3));
    archiveMock.mockRejectedValueOnce(new ApiError(500, 'Internal server error')).mockResolvedValueOnce({
      tag: { ...CARRIED, archivedAt: ARCHIVED_AT, archivedByName: 'Sam Sample' },
      changed: true,
    });
    const user = await ready();
    await user.click(screen.getByRole('button', { name: 'Archive area::mcp' }));
    await user.click(screen.getByRole('button', { name: 'Archive tag' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive area::mcp' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Internal server error');
    await user.click(within(dialog).getByRole('button', { name: 'Archive tag' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(archiveMock).toHaveBeenCalledTimes(2);
  });
});

// ── ac-12: the reserved name ───────────────────────────────────────────────────
describe("New tag with an archived tag's name (dec-2)", () => {
  const RESERVED = 'An archived tag has this name: restore it or choose another.';

  it('is refused inline in the server words, before a round-trip, in any case', async () => {
    tagAc(AC(12));
    const user = await ready();
    await user.click(screen.getByTestId('manage-tags-new'));
    await user.type(screen.getByTestId('tag-dialog-input'), 'Sprint::42');
    expect(screen.getByTestId('tag-dialog-block')).toHaveTextContent(RESERVED);
    expect(screen.getByTestId('tag-dialog-confirm')).toBeDisabled();
    expect(createMock).not.toHaveBeenCalled();
  });

  it("shows the server's refusal when the page had not seen the archive", async () => {
    tagAc(AC(12));
    createMock.mockRejectedValue(new Error(RESERVED));
    const user = await ready();
    await user.click(screen.getByTestId('manage-tags-new'));
    await user.type(screen.getByTestId('tag-dialog-input'), 'sprint::43');
    await user.click(screen.getByTestId('tag-dialog-confirm'));
    expect(await screen.findByTestId('tag-dialog-block')).toHaveTextContent(RESERVED);
  });
});

// ── ac-22: Milestones switched off ──────────────────────────────────────────────
describe('with Milestones switched off (ac-22)', () => {
  const ARCH_MS_OFF: TagWithCount = { ...ARCH_MS, milestone: { bound: true } };
  const LIVE_MS_OFF: TagWithCount = { ...LIVE_MS, milestone: { bound: true } };
  const REFUSAL = "A milestone's tag is archived with its milestone, and can't be archived or deleted on its own.";

  beforeEach(() => {
    fetchWithCountsMock.mockResolvedValue([CARRIED, LIVE_MS_OFF, ARCH_PLAIN, ARCH_MS_OFF]);
  });

  it("an archived milestone's tag is a plain archived row: no Archived with ms-N, no Open link", async () => {
    tagAc(AC(22));
    const user = await ready();
    await openArchived(user);
    const row = archivedRowFor('milestone::board-v2');
    expect(row).toHaveTextContent('Archived 20 Oct 2026 by Sam Sample');
    expect(row.textContent).not.toMatch(/ms-\d|Archived with/);
    expect(within(row).getByRole('link', { name: 'Filter the board' })).toBeInTheDocument();
  });

  it('restoring it on its own is not offered: a Restore that can never succeed is hidden', async () => {
    tagAc(AC(22));
    const user = await ready();
    await openArchived(user);
    const row = archivedRowFor('milestone::board-v2');
    expect(within(row).queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument();
    // A plain archived tag beside it keeps its Restore.
    expect(within(archivedRowFor('sprint::42')).getByRole('button', { name: 'Restore sprint::42' })).toBeEnabled();
    expect(restoreMock).not.toHaveBeenCalled();
  });

  it('archiving or deleting a live milestone tag on its own is still refused, naming no milestone', async () => {
    tagAc(AC(22));
    const user = await ready();
    for (const verb of ['Archive', 'Delete']) {
      await user.click(screen.getByRole('button', { name: `${verb} milestone::launch` }));
      const dialog = screen.getByRole('dialog', { name: "milestone::launch is a milestone's tag" });
      expect(dialog).toHaveTextContent(REFUSAL);
      // spec-590 c-69's pointer stays (no settings link: this viewer is no org admin).
      expect(dialog).toHaveTextContent('Milestones can be re-enabled from Memex settings in order to break the link.');
      expect(dialog.textContent).not.toMatch(/ms-\d/);
      const footer = screen.getByTestId('tag-milestone-dialog-footer');
      expect(within(footer).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel']);
      await user.click(within(footer).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    }
    expect(archiveMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('a Restore the server refuses as bound turns into the same refusal', async () => {
    tagAc(AC(22));
    fetchWithCountsMock.mockResolvedValue([ARCH_PLAIN]);
    restoreMock.mockRejectedValue(new ApiError(400, 'bound', TAG_MILESTONE_BOUND_CODE));
    const user = userEvent.setup();
    renderPage();
    // Only archived tags: the live list is empty, the Archived section still shows.
    await screen.findByTestId('archived-tags');
    expect(screen.queryByTestId('manage-tags-empty')).not.toBeInTheDocument();
    fetchWithCountsMock.mockResolvedValue([{ ...ARCH_PLAIN, milestone: { bound: true } }]);
    await openArchived(user);
    await user.click(screen.getByRole('button', { name: 'Restore sprint::42' }));
    expect(await screen.findByRole('dialog', { name: "sprint::42 is a milestone's tag" })).toBeInTheDocument();
  });
});

// ── review follow-ups: reserved name on Rename, 0-Spec Archive, focus, stale guard ──
describe('Rename into an archived tag\'s name (dec-2)', () => {
  it('is refused inline with the dec-2 sentence, not "already exists"', async () => {
    tagAc(AC(12));
    const user = await ready();
    await user.click(screen.getByRole('button', { name: 'Rename refactr' }));
    const dialog = screen.getByTestId('tag-rename-dialog');
    const input = within(dialog).getByTestId('tag-dialog-input');
    await user.clear(input);
    await user.type(input, 'SPRINT::42');
    expect(within(dialog).getByTestId('tag-dialog-block')).toHaveTextContent(
      'An archived tag has this name: restore it or choose another.',
    );
    expect(within(dialog).getByTestId('tag-dialog-confirm')).toBeDisabled();
  });
});

describe('Archive of a tag no Spec carries', () => {
  it('says no Spec carries it, never "the 0 Specs"', async () => {
    tagAc(AC(9));
    const user = await ready();
    await user.click(screen.getByRole('button', { name: 'Archive refactr' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive refactr' });
    expect(dialog).toHaveTextContent('No Spec carries it. It is no longer offered in pickers and filters.');
    expect(dialog.textContent).not.toMatch(/0 Specs/);
  });
});

describe('focus after a row leaves its list, or a dialog is swapped', () => {
  it("returns to the row's Delete button after the swapped \"can't be deleted\" dialog closes", async () => {
    tagAc(AC(9));
    deleteMock.mockRejectedValue(new ApiError(400, 'carried', TAG_CARRIED_BY_SPECS_CODE));
    const user = await ready();
    fetchWithCountsMock.mockResolvedValue([CARRIED, { ...LONE, assignedCount: 3 }, ONE, LIVE_MS, ARCH_PLAIN, ARCH_MS]);
    await user.click(screen.getByRole('button', { name: 'Delete refactr' }));
    await user.click(screen.getByRole('button', { name: 'Delete tag' }));
    const swapped = await screen.findByRole('dialog', { name: "refactr can't be deleted" });
    await user.click(within(swapped).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete refactr' })).toHaveFocus());
  });

  it("after the last Restore empties the Archived section, lands on the restored row's Archive button", async () => {
    tagAc(AC(3));
    fetchWithCountsMock.mockResolvedValue([CARRIED, ARCH_PLAIN]);
    restoreMock.mockResolvedValue({ tag: { ...ARCH_PLAIN, archivedAt: null, archivedByName: null }, changed: true });
    const user = await ready();
    await openArchived(user);
    await user.click(screen.getByRole('button', { name: 'Restore sprint::42' }));
    await waitFor(() => expect(screen.queryByTestId('archived-tags')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Archive sprint::42' })).toHaveFocus());
  });

  it('a stale refusal arriving after the person closed the dialog opens nothing', async () => {
    tagAc(AC(3));
    let reject!: (e: unknown) => void;
    deleteMock.mockReturnValue(
      new Promise((_resolve, rej) => {
        reject = rej;
      }),
    );
    const user = await ready();
    await user.click(screen.getByRole('button', { name: 'Delete refactr' }));
    await user.click(screen.getByRole('button', { name: 'Delete tag' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    reject(new ApiError(400, 'carried', TAG_CARRIED_BY_SPECS_CODE));
    await waitFor(() => expect(fetchWithCountsMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
